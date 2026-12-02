// Tests for the database: migrations load, and the scheduling and rental rules hold.
// Run: cd db && npm test
import { openLocalDb } from './local.mjs';

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
async function rejects(p, re) {
  try { await p; } catch (e) { if (re && !re.test(e.message)) throw new Error('wrong error: ' + e.message); return; }
  throw new Error('expected an error');
}
// The next date (at least 3 days out, so notice rules pass) that falls on weekday w (0 = Sunday).
// Written as the local calendar date: in the evening the UTC date is already tomorrow.
function next(w, after = 3) {
  const d = new Date(); d.setDate(d.getDate() + after);
  while (d.getDay() !== w) d.setDate(d.getDate() + 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const sat = next(6), tue = next(2), mon = next(1);

const db = await openLocalDb();
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const all = async (sql, args) => (await db.query(sql, args)).rows;
const book = async (p) => (await one('select book_appointment($1::jsonb) as a', [JSON.stringify(p)])).a;
// A shop-local time as an instant, computed by Postgres so time zones and DST are right.
const local = async (day, hhmm) => (await one(`select ((($1::date) + ($2::time)) at time zone shop_tz()) as t`, [day, hhmm])).t.toISOString();

console.log('Scheduling (' + sat + ' is a Saturday, ' + tue + ' a Tuesday)');

await test('Saturday has group measuring slots inside 10-5', async () => {
  const s = await all(`select * from available_slots('group_measure', $1, $1, 4)`, [sat]);
  assert(s.length > 0, 'no slots');
  const first = await one(`select to_char(min(starts_at) at time zone shop_tz(), 'HH24:MI') f, to_char(max(ends_at) at time zone shop_tz(), 'HH24:MI') l from available_slots('group_measure', $1, $1, 4)`, [sat]);
  assert(first.f === '10:00', 'first slot ' + first.f);
  assert(first.l <= '17:00', 'last slot ends ' + first.l);
});

await test('Tuesday (closed) has no slots', async () => {
  assert((await all(`select * from available_slots('fitting', $1, $1)`, [tue])).length === 0);
});

await test('closed days have no slots', async () => {
  await db.query(`insert into closed_days values ($1, 'Test closure')`, [sat]);
  assert((await all(`select * from available_slots('fitting', $1, $1)`, [sat])).length === 0);
  await db.query(`delete from closed_days where closed_on = $1`, [sat]);
});

await test('group visits get longer per person (30 + 10 each after the first)', async () => {
  assert((await one(`select appt_minutes('group_measure', 4) m`)).m === 60);
});

await test('too many people is refused', async () => {
  await rejects(book({ kind: 'fitting', starts_at: await local(sat, '11:00'), party_size: 5 }), /too_many_people/);
});

let groupBooking;
await test('booking picks a skilled staff member and the measuring room', async () => {
  groupBooking = await book({ kind: 'group_measure', starts_at: await local(sat, '11:00'), party_size: 4,
    customer: { first_name: 'Daniel', last_name: 'Okafor', email: 'daniel@example.com', phone: '+15855550142' } });
  assert(groupBooking.status === 'booked');
  assert(['Marco T.', 'Jess R.'].includes(groupBooking.staff.name), 'staff ' + JSON.stringify(groupBooking.staff));
  assert(groupBooking.room.name === 'Measuring room');
  assert(groupBooking.minutes === 60);
});

await test('the one measuring room can\'t be double-booked', async () => {
  await rejects(book({ kind: 'group_measure', starts_at: await local(sat, '11:30'), party_size: 1 }), /slot_taken/);
});

await test('the buffer after a visit stays free (11:00 + 60 min + 10 buffer)', async () => {
  await rejects(book({ kind: 'group_measure', starts_at: await local(sat, '12:05'), party_size: 1 }), /slot_taken/);
  const b = await book({ kind: 'group_measure', starts_at: await local(sat, '12:10'), party_size: 1 });
  assert(b.status === 'booked');
});

await test('two fittings at once get two staff and two rooms; a third is refused', async () => {
  const t = await local(sat, '14:00');
  const a = await book({ kind: 'fitting', starts_at: t });
  const b = await book({ kind: 'fitting', starts_at: t });
  assert(a.staff.id !== b.staff.id, 'same staff twice');
  assert(a.room.id !== b.room.id, 'same room twice');
  await rejects(book({ kind: 'fitting', starts_at: t }), /slot_taken/);
});

await test('the database itself refuses an overlapping booking for one person', async () => {
  const a = await one(`select staff_id, starts_at from appointments where id = $1`, [groupBooking.id]);
  await rejects(db.query(`insert into appointments (appt_kind, staff_id, starts_at, minutes) values ('fitting', $1, $2, 30)`, [a.staff_id, a.starts_at]), /appointments_staff_no_overlap|conflicting key/);
});

await test('alteration checks only go to the tailor, on his days', async () => {
  const s = await all(`select distinct st.key from available_slots('alteration_check', $1, $1) a join staff st on st.id = a.staff_id`, [mon]);
  assert(s.length === 1 && s[0].key === 'lou', JSON.stringify(s));
  assert((await all(`select * from available_slots('alteration_check', $1, $1)`, [sat])).length === 0, 'Lou is not in on Saturday');
});

await test('cancelling frees the slot', async () => {
  await one(`select cancel_appointment($1, 'test')`, [groupBooking.id]);
  const b = await book({ kind: 'group_measure', starts_at: await local(sat, '11:00'), party_size: 4 });
  assert(b.status === 'booked');
  groupBooking = b;
});

await test('rescheduling moves the booking, or leaves it alone if the new time is taken', async () => {
  const moved = (await one(`select reschedule_appointment($1, $2) r`, [groupBooking.id, await local(sat, '15:00')])).r;
  assert(new Date(moved.starts_at).toISOString() === await local(sat, '15:00'));
  const blocker = await book({ kind: 'group_measure', starts_at: await local(sat, '10:00'), party_size: 1 });
  await rejects(db.query(`select reschedule_appointment($1, $2)`, [groupBooking.id, await local(sat, '10:00')]), /slot_taken/);
  const still = await one(`select starts_at, appt_status from appointments where id = $1`, [groupBooking.id]);
  assert(still.appt_status === 'booked' && still.starts_at.toISOString() === await local(sat, '15:00'), 'booking changed after a failed move');
  assert(blocker.status === 'booked');
});

await test('a lapsed hold frees up', async () => {
  const h = await book({ kind: 'fitting', starts_at: await local(sat, '16:30'), status: 'held', hold_minutes: 60 });
  await db.query(`update appointments set hold_expires_at = now() - interval '1 minute' where id = $1`, [h.id]);
  const s = await all(`select options from available_slots('fitting', $1, $1) where starts_at = $2`, [sat, await local(sat, '16:30')]);
  assert(s.length && s[0].options === 2, 'expired hold still blocking: ' + JSON.stringify(s));
});

await test('bookings made too soon are refused (12 hours notice for fittings)', async () => {
  const soon = await one(`select date_trunc('hour', now() + interval '2 hours') t`);
  await rejects(book({ kind: 'fitting', starts_at: soon.t.toISOString() }), /slot_taken/);
});

await test('the same customer is found again by email, not duplicated', async () => {
  await book({ kind: 'fitting', starts_at: await local(sat, '13:00'), customer: { first_name: 'Dan', email: 'DANIEL@example.com' } });
  assert((await one(`select count(*)::int n from customers where lower(email) = 'daniel@example.com'`)).n === 1);
});

await test('a month view lists open days with slot counts', async () => {
  const d = await all(`select * from available_days('consult', $1::date, $1::date + 13)`, [mon]);
  assert(d.length >= 8, 'only ' + d.length + ' open days in two weeks');
  assert(!d.some((x) => new Date(x.day).getUTCDay() === 2), 'a Tuesday showed as open');
});

console.log('Sync queue');

await test('each booking queued its BridalLive push and confirmation exactly once', async () => {
  const q = await all(`select topic, count(*)::int n from outbox where topic in ('appointment.created', 'message.booking_confirm') group by topic`);
  const created = q.find((x) => x.topic === 'appointment.created');
  const n = (await one(`select count(*)::int n from appointments`)).n;
  assert(created && created.n === n, JSON.stringify(q) + ' vs ' + n + ' bookings');
  assert((await one(`select enqueue('appointment.created', '{}', 'appointment.created:' || $1) id`, [groupBooking.id])).id === null, 'duplicate queued');
});

await test('claiming hands each job out once, failures back off, success finishes', async () => {
  const batch = await all(`select * from claim_outbox(3)`);
  assert(batch.length === 3);
  const again = await all(`select id from claim_outbox(100) where id = any($1)`, [batch.map((b) => b.id)]);
  assert(again.length === 0, 'claimed twice');
  await db.query(`select finish_outbox($1, false, 'BridalLive timed out')`, [batch[0].id]);
  await db.query(`select finish_outbox($1, true)`, [batch[1].id]);
  const r = await all(`select id, status, next_attempt_at > now() later from outbox where id = any($1) order by id`, [[batch[0].id, batch[1].id]]);
  assert(r[0].status === 'failed' && r[0].later, 'no backoff');
  assert(r[1].status === 'done');
});

console.log('Double booking');

const nina = { first_name: 'Nina', last_name: 'Park', email: 'nina@example.com', phone: '+15855550177' };
await test('the same booking sent twice (a double click) gives back the first one', async () => {
  const req = { kind: 'fitting', starts_at: await local(sat, '15:30'), customer: nina };
  const first = await book(req);
  const n = (await one(`select count(*)::int n from appointments where appt_status = 'booked'`)).n;
  const again = await book(req);
  assert(again.id === first.id, 'made a second booking ' + again.id);
  assert((await one(`select count(*)::int n from appointments where appt_status = 'booked'`)).n === n, 'count changed');
});

await test('one customer can\'t hold two visits that overlap', async () => {
  await rejects(book({ kind: 'consult', starts_at: await local(sat, '15:30'), customer: nina }), /already_booked/);
  const after = await one(`select starts_at from available_slots('consult', $1, $1) where starts_at >= $2 order by starts_at limit 1`, [sat, await local(sat, '16:00')]);
  assert(after, 'no consult open after 4 PM');
  await book({ kind: 'consult', starts_at: after.starts_at.toISOString(), customer: nina });   // once the fitting is over is fine
});

await test('nobody in a wedding party can be booked into two overlapping visits', async () => {
  const ev = (await one(`insert into events (event_kind, title) values ('wedding', 'Test & Party') returning id`)).id;
  const m = (await one(`insert into party_members (event_id, display_name, party_role) values ($1, 'Sam Lee', 'Groomsman') returning id`, [ev])).id;
  await book({ kind: 'fitting', starts_at: await local(sat, '12:30'), customer: { first_name: 'Groom', email: 'groom@example.com' }, event_id: ev, attendee_member_ids: [m] });
  await rejects(book({ kind: 'fitting', starts_at: await local(sat, '12:30'), customer: { first_name: 'Best', email: 'best@example.com' }, event_id: ev, attendee_member_ids: [m] }), /already_booked/);
});

await test('a counter booking with no staff member is given a free one, so it blocks that time', async () => {
  const at = await local(mon, '14:00');
  const open = async () => ((await one(`select options from available_slots('fitting', $1, $1) where starts_at = $2`, [mon, at])) || {}).options || 0;
  const before = await open();
  assert(before > 0, 'nobody free at 2:00 to begin with');
  const r = (await one(`select import_external_appointment($1::jsonb) r`, [JSON.stringify({ external_id: 'T-1', kind: 'fitting', starts_at: at, minutes: 30 })])).r;
  assert(r.action === 'imported', JSON.stringify(r));
  const a = await one(`select staff_id from appointments where id = $1`, [r.id]);
  assert(a.staff_id, 'no staff member given');
  assert(await open() === before - 1, 'the website can still book everyone at 2:00');
});

await test('a counter booking when everyone is busy is flagged for the shop', async () => {
  const at = await local(mon, '14:00');
  let last;
  for (let i = 2; i <= 8 && (!last || last.action !== 'clash'); i++)
    last = (await one(`select import_external_appointment($1::jsonb) r`, [JSON.stringify({ external_id: 'T-' + i, kind: 'fitting', starts_at: at, minutes: 30 })])).r;
  assert(last.action === 'clash', 'never flagged: ' + JSON.stringify(last));
  assert(!(await one(`select 1 x from available_slots('fitting', $1, $1) where starts_at = $2`, [mon, at])), '2:00 still offered');
  assert((await all(`select 1 from tasks where title = 'Double booking to sort out' and done_at is null`)).length >= 1);
});

await test('tomorrow\'s reminders queue once', async () => {
  const t = (await one(`select date_trunc('hour', now() + interval '24 hours') t`)).t;
  const c = (await one(`select upsert_customer('{"first_name":"Ravi","email":"ravi@example.com"}') id`)).id;
  await db.query(`insert into appointments (appt_kind, customer_id, starts_at, minutes) values ('pickup', $1, $2, 15)`, [c, t]);
  assert((await one(`select queue_reminders() n`)).n === 1);
  assert((await one(`select queue_reminders() n`)).n === 0);
});

console.log('Rentals');

await test('one barcoded jacket can\'t be held for overlapping dates', async () => {
  await db.exec(`
    insert into suit_styles (name, category, rent_price) values ('Black tuxedo, peak lapel', 'tux', 189);
    insert into inventory_units (barcode, style_id, size_label, chest, coat_length) values ('J-0412', 1, '40R', 40, 'R');
    insert into orders (order_kind) values ('wedding_rental'), ('wedding_rental');
    insert into order_lines (order_id, piece, line_kind, price) values (1, 'coat', 'rent', 0), (2, 'coat', 'rent', 0);
    insert into rental_holds (order_line_id, barcode, hold_period) values (1, 'J-0412', '[2027-01-21,2027-01-26)');`);
  await rejects(db.query(`insert into rental_holds (order_line_id, barcode, hold_period) values (2, 'J-0412', '[2027-01-25,2027-01-28)')`), /rental_holds_no_overlap|conflicting key/);
  await db.query(`insert into rental_holds (order_line_id, barcode, hold_period) values (2, 'J-0412', '[2027-01-26,2027-01-29)')`);
});

await test('a released hold no longer blocks', async () => {
  await db.query(`update rental_holds set hold_status = 'released' where order_line_id = 1`);
  await db.query(`insert into rental_holds (order_line_id, barcode, hold_period) values (1, 'J-0412', '[2027-01-20,2027-01-23)')`);
});

console.log((failed ? 'FAILED ' : 'All passed: ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
