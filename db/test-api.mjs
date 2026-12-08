// End-to-end test of the scheduling API and the BridalLive sync, against the local database and
// the stand-in BridalLive. Run: cd db && node test-api.mjs
import { apiFromEnv } from '../server/index.mjs';

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 3).join('\n       ')); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
function next(w, after = 3) { const d = new Date(); d.setDate(d.getDate() + after); while (d.getDay() !== w) d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
const sat = next(6);

const api = await apiFromEnv({ ...process.env, LOCAL_DB_DIR: 'memory', CRON_SECRET: '' });
const call = async (method, path, body) => {
  const r = await api(new Request('http://localhost' + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, body: await r.json() };
};
const db = api.db, bl = api.bl;
const sql = async (q, a) => (await db.pg.query(q, a)).rows;

console.log('Scheduling API (local mode, stand-in BridalLive)');

await test('lists the kinds of visit that can be booked online', async () => {
  const r = await call('GET', '/api/schedule/types');
  assert(r.status === 200 && r.body.mode === 'local');
  const kinds = r.body.types.map((t) => t.kind);
  assert(kinds.includes('consult') && kinds.includes('group_measure') && !kinds.includes('alteration_check'), kinds.join());
});

await test('a month view shows open days, never a Tuesday', async () => {
  const to = new Date(new Date(sat).getTime() + 27 * 864e5).toISOString().slice(0, 10);
  const r = await call('GET', `/api/schedule/days?kind=consult&from=${sat}&to=${to}`);
  assert(r.status === 200 && r.body.days.length >= 18, JSON.stringify(r.body).slice(0, 200));
  assert(!r.body.days.some((d) => new Date(d.date + 'T12:00:00Z').getUTCDay() === 2));
});

await test('asking for more than two months is refused', async () => {
  assert((await call('GET', '/api/schedule/days?kind=consult&from=2026-12-01&to=2027-06-01')).status === 400);
});

let slot;
await test('one day\'s open times come with shop-local labels', async () => {
  const r = await call('GET', `/api/schedule/slots?kind=group_measure&date=${sat}&size=4`);
  assert(r.status === 200 && r.body.slots.length > 0);
  assert(r.body.slots[0].time === '10:00 AM', r.body.slots[0].time);
  slot = r.body.slots.find((s) => s.time === '11:00 AM');
  assert(slot, 'no 11:00 slot');
  assert(!r.body.slots.some((s) => s.time === '10:15 AM'), 'times should be every 30 minutes');
});

let booking;
await test('booking works and comes back with who and where', async () => {
  const r = await call('POST', '/api/schedule/book', { kind: 'group_measure', starts_at: slot.starts_at, party_size: 4,
    customer: { first_name: 'Daniel', last_name: 'Okafor', email: 'Daniel@Example.com', phone: '(585) 555-0142' }, notes: 'Groom plus 3' });
  assert(r.status === 200 && r.body.ok, JSON.stringify(r.body));
  booking = r.body.booking;
  assert(booking.time === '11:00 AM' && booking.room === 'Measuring room' && ['Marco', 'Jess'].includes(booking.with), JSON.stringify(booking));
});

await test('the booking reached BridalLive right away, with its type, room and person linked', async () => {
  const a = bl._appointments().find((x) => /Groom plus 3/.test(x.notes || ''));
  assert(a, 'not in BridalLive: ' + JSON.stringify(bl._appointments()));
  assert(a.typeId === 302 && a.fittingRoomId === 41 && [11, 12].includes(a.employeeId), JSON.stringify(a));
  assert(a.startDateTime === sat + 'T11:00:00', a.startDateTime);
  const ref = await sql(`select external_id from external_refs where entity = 'appointment' and local_id = $1`, [String(booking.id)]);
  assert(ref.length === 1 && Number(ref[0].external_id) === a.id);
});

await test('the confirmation text was written, and logged as unsent (no text service set up)', async () => {
  const m = await sql(`select m.body, r.delivered_at, r.error from messages m join message_recipients r on r.message_id = m.id where m.appointment_id = $1`, [booking.id]);
  assert(m.length === 1 && /Hi Daniel, you're booked for group measuring on Saturday/.test(m[0].body), JSON.stringify(m));
  assert(m[0].delivered_at === null && /not sent/.test(m[0].error));
});

await test('the same time can\'t be taken twice (only one measuring room)', async () => {
  const r = await call('POST', '/api/schedule/book', { kind: 'group_measure', starts_at: slot.starts_at, party_size: 1, customer: { first_name: 'Kevin', phone: '585-555-0101' } });
  assert(r.status === 409 && r.body.code === 'slot_taken', JSON.stringify(r.body));
});

await test('a booking needs a name and a way to reach them', async () => {
  assert((await call('POST', '/api/schedule/book', { kind: 'fitting', starts_at: slot.starts_at, customer: { first_name: 'X' } })).status === 400);
  assert((await call('POST', '/api/schedule/book', { kind: 'fitting', starts_at: slot.starts_at, customer: { email: 'x@example.com' } })).status === 400);
});

await test('a counter booking made in BridalLive comes in on the next sync and blocks that time', async () => {
  // Both fitting staff on Saturday (Marco 11, Jess 12) get a 2 PM fitting at the counter.
  await bl._counterBooking({ typeId: 303, appointmentType: { id: 303 }, startDateTime: sat + 'T14:00:00', duration: 30, employeeId: 11, fittingRoomId: 42, status: 'Booked', contactName: 'Walk In', email: 'walkin@example.com' });
  await bl._counterBooking({ typeId: 303, appointmentType: { id: 303 }, startDateTime: sat + 'T14:00:00', duration: 30, employeeId: 12, fittingRoomId: 43, status: 'Booked', contactName: 'Phone Call' });
  const before = (await call('GET', `/api/schedule/slots?kind=fitting&date=${sat}`)).body.slots.find((s) => s.time === '2:00 PM');
  assert(before, '2 PM should be open before the sync');
  const s = await call('GET', '/api/sync/run');
  assert(s.status === 200 && s.body.ok, JSON.stringify(s.body));
  assert(s.body.pulled.imported === 2 && s.body.pulled.ours === 1, JSON.stringify(s.body.pulled));
  const after = (await call('GET', `/api/schedule/slots?kind=fitting&date=${sat}`)).body.slots.find((s) => s.time === '2:00 PM');
  assert(!after, '2 PM still open after the sync');
});

await test('running the sync again changes nothing (no duplicates)', async () => {
  const n = (await sql(`select count(*)::int n from appointments`))[0].n;
  await call('GET', '/api/sync/run');
  assert((await sql(`select count(*)::int n from appointments`))[0].n === n);
});

await test('a counter booking that clashes is kept and flagged for the shop, not dropped', async () => {
  await bl._counterBooking({ typeId: 302, startDateTime: sat + 'T11:15:00', duration: 30, employeeId: null, fittingRoomId: 41, status: 'Booked', contactName: 'Double Booked' });
  const s = await call('GET', '/api/sync/run');
  assert(s.body.pulled.clashes === 1, JSON.stringify(s.body.pulled));
  const t = await sql(`select title from tasks where done_at is null`);
  assert(t.length === 1 && t[0].title === 'Double booking to sort out');
});

await test('a counter booking made since the last sync still stops the website booking over it', async () => {
  const three = (await call('GET', `/api/schedule/slots?kind=fitting&date=${sat}`)).body.slots.find((s) => s.time === '3:00 PM');
  assert(three, '3 PM should be open');
  // Both fitting staff get a 3 PM fitting at BridalLive's counter, and no sync runs.
  await bl._counterBooking({ typeId: 303, appointmentType: { id: 303 }, startDateTime: sat + 'T15:00:00', duration: 30, employeeId: 11, fittingRoomId: 42, status: 'Booked', contactName: 'Counter One' });
  await bl._counterBooking({ typeId: 303, appointmentType: { id: 303 }, startDateTime: sat + 'T15:00:00', duration: 30, employeeId: 12, fittingRoomId: 43, status: 'Booked', contactName: 'Counter Two' });
  const r = await call('POST', '/api/schedule/book', { kind: 'fitting', starts_at: three.starts_at, customer: { first_name: 'Late', phone: '585-555-0199' } });
  assert(r.status === 409 && r.body.code === 'slot_taken', JSON.stringify(r.body));
});

await test('pressing Confirm twice makes one booking, not two', async () => {
  const four = (await call('GET', `/api/schedule/slots?kind=fitting&date=${sat}`)).body.slots.find((s) => s.time === '4:00 PM');
  const req = { kind: 'fitting', starts_at: four.starts_at, customer: { first_name: 'Theo', email: 'theo@example.com' } };
  const a = await call('POST', '/api/schedule/book', req);
  const b = await call('POST', '/api/schedule/book', req);
  assert(a.status === 200 && b.status === 200 && a.body.booking.id === b.body.booking.id, JSON.stringify([a.body, b.body]));
});

await test('cancelling needs the booking\'s email, then cancels in BridalLive too', async () => {
  assert((await call('POST', '/api/schedule/cancel', { id: booking.id, email: 'someone@else.com' })).status === 404);
  const r = await call('POST', '/api/schedule/cancel', { id: booking.id, email: 'daniel@example.com' });
  assert(r.status === 200, JSON.stringify(r.body));
  const a = bl._appointments().find((x) => /Groom plus 3/.test(x.notes || ''));
  assert(a.status === 'Cancelled', a.status);
});

console.log('Tagged photos (stand-in Instagram)');

await test('the sync pulls tagged posts in as pending, and nothing shows until staff approve', async () => {
  const s = await call('POST', '/api/social/sync');
  // (The scheduled sync earlier in these tests already pulled them in, so none are new here.)
  assert(s.status === 200 && s.body.seen === 7 && s.body.live === false, JSON.stringify(s.body));
  const pub = await call('GET', '/api/social/tagged');
  assert(pub.status === 200 && pub.body.posts.length === 0, 'shown before approval: ' + JSON.stringify(pub.body));
  const q = await call('GET', '/api/social/review');
  assert(q.body.posts.length === 7 && q.body.posts.every((p) => p.status === 'pending'));
});

await test('approving a post puts it on the site; hiding takes it off', async () => {
  const q = (await call('GET', '/api/social/review')).body.posts;
  const a = await call('POST', '/api/social/review', { id: q[0].id, status: 'approved', alt: 'A prom crew in black tuxedos', by: 'Jess' });
  assert(a.status === 200 && a.body.post.status === 'approved', JSON.stringify(a.body));
  await call('POST', '/api/social/review', { id: q[1].id, status: 'approved' });
  let pub = (await call('GET', '/api/social/tagged')).body.posts;
  assert(pub.length === 2 && pub.some((p) => p.alt === 'A prom crew in black tuxedos'), JSON.stringify(pub));
  await call('POST', '/api/social/review', { id: q[1].id, status: 'hidden' });
  pub = (await call('GET', '/api/social/tagged')).body.posts;
  assert(pub.length === 1, 'hidden post still shown');
});

await test('pulling again keeps the review decisions and adds nothing twice', async () => {
  const s = await call('POST', '/api/social/sync');
  assert(s.body.added === 0 && s.body.gone === 0, JSON.stringify(s.body));
  assert((await call('GET', '/api/social/tagged')).body.posts.length === 1);
});

await test('a post that is no longer tagged stops showing', async () => {
  const shown = (await call('GET', '/api/social/tagged')).body.posts[0];
  const ig = api.ig;
  const orig = ig.tagged;
  ig.tagged = async () => (await orig()).filter((p) => p.username !== shown.username);   // that post was untagged
  const s = await call('POST', '/api/social/sync');
  ig.tagged = orig;
  assert(s.body.gone === 1, JSON.stringify(s.body));
  assert((await call('GET', '/api/social/tagged')).body.posts.length === 0);
});

await test('the review queue and approving need the staff secret off localhost', async () => {
  const strict = await apiFromEnv({ ...process.env, LOCAL_DB_DIR: 'memory', CRON_SECRET: '', STAFF_SECRET: 'staff-pass' });
  const r1 = await strict(new Request('https://shop.example/api/social/review'));
  const r2 = await strict(new Request('https://shop.example/api/social/review', { headers: { authorization: 'Bearer staff-pass' } }));
  const r3 = await strict(new Request('https://shop.example/api/social/tagged'));
  assert(r1.status === 401 && r2.status === 200 && r3.status === 200, [r1.status, r2.status, r3.status].join(' '));
});

console.log('Prom crews (one crew per person)');

const prom = { school: 'Penfield High School', prom_date: '2027-05-15' };
let flamingo;
await test('a driver starts a crew and gets a private link for each rider', async () => {
  const r = await call('POST', '/api/prom/crew', { ...prom, crew_name: 'Crew Flamingo', dress: 'burgundy', leader: { first_name: 'Marcus', phone: '(585) 555-0190' }, riders: ['Jayden', 'Tyler', 'Andre'] });
  assert(r.status === 200 && r.body.crew.size === 4 && r.body.crew.riding === 1, JSON.stringify(r.body));
  flamingo = r.body.crew;
  assert(flamingo.members.filter((m) => m.role === 'Rider').every((m) => m.code && m.code.length === 10), 'missing invite codes');
});

const code = (crew, name) => crew.members.find((m) => m.name === name).code;
await test('a rider joins with their link; the answer shows no one else’s link', async () => {
  const r = await call('POST', '/api/prom/join', { code: code(flamingo, 'Jayden'), first_name: 'Jayden', phone: '585-555-0111' });
  assert(r.status === 200 && r.body.crew.riding === 2, JSON.stringify(r.body));
  assert(r.body.crew.members.every((m) => !('code' in m)), 'leaked invite codes');
});

await test('opening your own link again is fine; someone else using it is refused', async () => {
  assert((await call('POST', '/api/prom/join', { code: code(flamingo, 'Jayden'), first_name: 'Jayden', phone: '5855550111' })).status === 200);
  const r = await call('POST', '/api/prom/join', { code: code(flamingo, 'Jayden'), first_name: 'Kyle', phone: '585-555-0177' });
  assert(r.status === 409 && r.body.code === 'seat_taken', JSON.stringify(r.body));
});

let biscayne;
await test('nobody can ride in two crews for the same prom', async () => {
  const b = await call('POST', '/api/prom/crew', { ...prom, crew_name: 'Crew Biscayne', leader: { first_name: 'Devin', phone: '585-555-0122' }, riders: ['Jayden', 'Marcus'] });
  assert(b.status === 200, JSON.stringify(b.body));
  biscayne = b.body.crew;
  const j = await call('POST', '/api/prom/join', { code: code(biscayne, 'Jayden'), first_name: 'Jayden', phone: '(585) 555-0111' });
  assert(j.status === 409 && j.body.code === 'already_in_crew' && /Crew Flamingo/.test(j.body.message), JSON.stringify(j.body));
  const d = await call('POST', '/api/prom/join', { code: code(biscayne, 'Marcus'), first_name: 'Marcus', phone: '585 555 0190' });
  assert(d.status === 409 && d.body.code === 'already_in_crew', 'the Flamingo driver joined another crew');
});

await test('a driver can’t start a second crew for the same prom', async () => {
  const r = await call('POST', '/api/prom/crew', { ...prom, crew_name: 'Crew Neon Palm', leader: { first_name: 'Marcus', phone: '+15855550190' }, riders: [] });
  assert(r.status === 409 && r.body.code === 'already_in_crew', JSON.stringify(r.body));
});

await test('a different school’s prom is a different crew', async () => {
  const r = await call('POST', '/api/prom/crew', { school: 'Fairport High School', prom_date: '2027-05-15', crew_name: 'Crew Ocean Drive', leader: { first_name: 'Jayden', phone: '585-555-0111' }, riders: [] });
  assert(r.status === 200, JSON.stringify(r.body));
});

await test('leaving a crew frees you to join another', async () => {
  const l = await call('POST', '/api/prom/leave', { code: code(flamingo, 'Jayden') });
  assert(l.status === 200 && l.body.crew.riding === 1, JSON.stringify(l.body));
  const j = await call('POST', '/api/prom/join', { code: code(biscayne, 'Jayden'), first_name: 'Jayden', phone: '585-555-0111' });
  assert(j.status === 200 && j.body.crew.riding === 2, JSON.stringify(j.body));
  const d = await call('POST', '/api/prom/leave', { code: code(flamingo, 'Marcus') });
  assert(d.status === 409 && d.body.code === 'driver_cannot_leave');
});

await test('two links opened at once for the same person still give one seat', async () => {
  const a = await call('POST', '/api/prom/crew', { ...prom, crew_name: 'Crew Pastel Coast', leader: { first_name: 'Ana', phone: '585-555-0133' }, riders: ['Sam'] });
  const b = await call('POST', '/api/prom/crew', { ...prom, crew_name: 'Crew Vice', leader: { first_name: 'Bo', phone: '585-555-0144' }, riders: ['Sam'] });
  const [x, y] = await Promise.all([
    call('POST', '/api/prom/join', { code: code(a.body.crew, 'Sam'), first_name: 'Sam', phone: '585-555-0155' }),
    call('POST', '/api/prom/join', { code: code(b.body.crew, 'Sam'), first_name: 'Sam', phone: '585-555-0155' })
  ]);
  assert([x.status, y.status].sort().join() === '200,409', x.status + ' ' + y.status);
});

console.log('Prom crew codes');

let neon;
await test('a new crew gets a shareable code from its name, plus its logo and venue', async () => {
  const r = await call('POST', '/api/prom/crew', { school: 'Brighton High School', prom_date: '2027-05-22', venue: 'Oak Hill Country Club', crew_name: 'Crew Neon Palm', logo: 'palm', leader: { first_name: 'Rico', phone: '585-555-0161' }, riders: ['Leo'] });
  assert(r.status === 200, JSON.stringify(r.body));
  neon = r.body.crew;
  assert(/^NNPL-\d{4}$/.test(neon.code), 'code ' + neon.code);
  assert(neon.logo === 'palm' && neon.venue === 'Oak Hill Country Club');
});

await test('the code shows the crew before joining, with first names only', async () => {
  const r = await call('GET', '/api/prom/crew?code=' + neon.code.toLowerCase());
  assert(r.status === 200 && r.body.crew.crew === 'Crew Neon Palm' && r.body.crew.driver === 'Rico', JSON.stringify(r.body));
  assert(!JSON.stringify(r.body).includes('555'), 'phone numbers in the preview');
  assert((await call('GET', '/api/prom/crew?code=NOPE-0000')).status === 404);
});

await test('joining with the code takes the seat the driver listed, or adds one', async () => {
  const a = await call('POST', '/api/prom/join', { crew_code: neon.code, first_name: 'Leo', phone: '585-555-0162' });
  assert(a.status === 200 && a.body.crew.size === 2 && a.body.crew.riding === 2, JSON.stringify(a.body));
  const b = await call('POST', '/api/prom/join', { crew_code: neon.code, first_name: 'Max', phone: '585-555-0163' });
  assert(b.status === 200 && b.body.crew.size === 3 && b.body.crew.riding === 3, JSON.stringify(b.body));
  const again = await call('POST', '/api/prom/join', { crew_code: neon.code, first_name: 'Max', phone: '5855550163' });
  assert(again.status === 200 && again.body.crew.size === 3, 'joining twice added a seat');
});

await test('the one-crew rule holds for codes too', async () => {
  const other = await call('POST', '/api/prom/crew', { school: 'Brighton High School', prom_date: '2027-05-22', crew_name: 'Crew Vice', leader: { first_name: 'Tess', phone: '585-555-0164' } });
  const r = await call('POST', '/api/prom/join', { crew_code: other.body.crew.code, first_name: 'Max', phone: '585-555-0163' });
  assert(r.status === 409 && r.body.code === 'already_in_crew' && /Crew Neon Palm/.test(r.body.message), JSON.stringify(r.body));
});

console.log('Prom mission (points, ride, discount, Suit Up top 10)');

let sun, sunDriver;
const missionOf = async (code) => (await call('GET', '/api/prom/mission?code=' + code)).body.mission;
const step = (m, id) => m.steps.find((x) => x.id === id);
await test('a new crew starts in the Bug: 100 for starting + 50 for the ride = 3% off', async () => {
  const r = await call('POST', '/api/prom/crew', { school: 'Webster High School', prom_date: '2027-05-29', crew_name: 'Crew Sunset Dolphins', logo: 'sun', leader: { first_name: 'Ana', phone: '585-555-0170' }, riders: ['Bea', 'Cal'] });
  sun = r.body.crew;
  sunDriver = sun.members.find((m) => m.role === 'Driver').code;
  const m = await missionOf(sun.code);
  assert(m.points === 150 && m.ride.name === 'The Bug' && m.discount === 3 && m.next_ride.name === 'Roadster' && m.next_percent_at === 200, JSON.stringify(m));
});

await test('a bigger car is worth more points, and the points set the discount', async () => {
  await call('POST', '/api/prom/join', { crew_code: sun.code, first_name: 'Bea', phone: '585-555-0171' });
  await call('POST', '/api/prom/join', { crew_code: sun.code, first_name: 'Cal', phone: '585-555-0172' });
  let m = await missionOf(sun.code);
  assert(m.size === 3 && m.ride.name === 'Roadster' && m.points === 250 && m.discount === 5, 'after riders: ' + m.points + ' ' + m.ride.name);
  const look = await call('POST', '/api/prom/look', { code: sunDriver, look: { name: 'Flamingo', jacket: 'pink', vest: 'yellow', lapel: 'shawl' } });
  assert(look.status === 200 && look.body.mission.points === 350 && look.body.mission.discount === 7, JSON.stringify(look.body));
  assert((await call('GET', '/api/prom/crew?code=' + sun.code)).body.crew.look === 'Flamingo', 'the preview should show the crew’s look');
  await sql(`insert into appointments (appt_kind, event_id, starts_at, minutes) values ('group_measure', $1, now() + interval '20 days', 60)`, [sun.event_id]);
  m = await missionOf(sun.code);
  assert(m.points === 500 && m.discount === 10 && m.ride.name === 'Roadster' && step(m, 'booked').done, 'after booking: ' + m.points);
});

await test('a built look keeps its colours, drops anything else, and is called Our own look', async () => {
  const r = await call('POST', '/api/prom/look', { code: sunDriver, look: { custom: true, name: 'Something rude', kind: 'suit', jacket: '#b38b5d', lapel: 'notch', layer: 'vest', layerColor: '#B38B5D', neck: 'long', neckColor: 'red; drop table', pants: '#B38B5D', extra: 'x' } });
  assert(r.status === 200, JSON.stringify(r.body));
  const c = (await call('GET', '/api/prom/crew?code=' + sun.code)).body.crew;
  assert(c.look === 'Our own look' && c.look_spec.jacket === '#B38B5D' && c.look_spec.neckColor === '#0A0A0B' && !('extra' in c.look_spec), JSON.stringify(c.look_spec));
  await call('POST', '/api/prom/look', { code: sunDriver, look: { name: 'Flamingo' } });
});

await test('only the driver can set the look', async () => {
  const notDriver = sun.members.find((m) => m.name === 'Bea').code;
  assert((await call('POST', '/api/prom/look', { code: notDriver, look: { name: 'Vice' } })).status === 403);
});

await test('Suit Up scores count once per player, and the top 10 is across every crew', async () => {
  const bea = sun.members.find((m) => m.name === 'Bea').code;
  const cal = sun.members.find((m) => m.name === 'Cal').code;
  const a = await call('POST', '/api/prom/suitup', { code: bea, score: 9200 });
  assert(a.status === 200 && a.body.rank === 1, JSON.stringify(a.body));
  await call('POST', '/api/prom/suitup', { code: bea, score: 4000 });          // a worse game doesn't count twice
  await call('POST', '/api/prom/suitup', { code: cal, score: 7000 });
  const m = await missionOf(sun.code);
  // 500 + two players (2 × 25) + 1st (300) + 2nd (250) = 1,100 points = 22% off
  assert(step(m, 'played').count === 2 && step(m, 'top10').points === 550 && m.points === 1100 && m.discount === 22, JSON.stringify(m.points) + ' ' + m.discount);
  const top = (await call('GET', '/api/prom/suitup/top')).body.top;
  assert(top[0].name === 'Bea' && top[0].crew === 'Crew Sunset Dolphins' && top[0].bonus === 300 && !JSON.stringify(top).includes('555'), JSON.stringify(top));
});

await test('a score from someone who hasn’t joined is refused', async () => {
  const invited = (await call('POST', '/api/prom/crew', { school: 'Webster High School', prom_date: '2027-05-29', crew_name: 'Crew Wave', leader: { first_name: 'Dee', phone: '585-555-0173' }, riders: ['Eli'] })).body.crew;
  const eli = invited.members.find((m) => m.name === 'Eli').code;
  assert((await call('POST', '/api/prom/suitup', { code: eli, score: 80000 })).status === 403);
});

await test('joining hands back your own player code, and it sends Suit Up scores', async () => {
  const j = await call('POST', '/api/prom/join', { crew_code: sun.code, first_name: 'Dot', phone: '585-555-0174' });
  assert(j.status === 200 && j.body.you && j.body.you.code && j.body.you.code.length === 10, JSON.stringify(j.body));
  const r = await call('POST', '/api/prom/suitup', { code: j.body.you.code, score: 100000 - 14200 });
  assert(r.status === 200 && r.body.rank >= 1, JSON.stringify(r.body));
  const fake = await call('POST', '/api/prom/suitup', { code: j.body.you.code, score: 100000 - 900 });
  assert(fake.status === 400 && fake.body.code === 'bad_score', 'a 0.9 second run was accepted');
  await call('POST', '/api/prom/leave', { code: j.body.you.code });
});

console.log('Crew names (generator, filter, moderation)');

const p3 = { school: 'Victor High School', prom_date: '2027-06-05' };
await test('suggested names are generated, different, and skip names taken at that prom', async () => {
  const a = await call('POST', '/api/prom/crew', { ...p3, crew_name: 'Crew Neon Panthers', leader: { first_name: 'Gus', phone: '585-555-0180' } });
  assert(a.status === 200 && a.body.crew.name_status === 'ok', 'generated name not approved: ' + JSON.stringify(a.body));
  const r = await call('GET', '/api/prom/names?school=Victor High School&date=2027-06-05&n=8');
  assert(r.body.names.length === 8 && new Set(r.body.names).size === 8, JSON.stringify(r.body));
  assert(!r.body.names.map((n) => n.toLowerCase()).includes('crew neon panthers'), 'suggested a taken name');
});

await test('two crews at the same prom can’t share a name', async () => {
  const r = await call('POST', '/api/prom/crew', { ...p3, crew_name: 'crew neon panthers', leader: { first_name: 'Hal', phone: '585-555-0181' } });
  assert(r.status === 409 && r.body.code === 'name_taken', JSON.stringify(r.body));
});

await test('explicit and drug names are refused, clean custom names wait for staff', async () => {
  for (const bad of ['Crew Sh1t Show', 'Crew A$$ Kings', 'Crew Weed', 'Crew F.U.C.K']) {
    const r = await call('POST', '/api/prom/crew', { ...p3, crew_name: bad, leader: { first_name: 'Ivy', phone: '585-555-0182' } });
    assert(r.status === 400 && r.body.code === 'bad_name', bad + ' got through: ' + JSON.stringify(r.body));
  }
  const ok = await call('POST', '/api/prom/crew', { ...p3, crew_name: 'Victor Peacocks', leader: { first_name: 'Ivy', phone: '585-555-0182' } });
  assert(ok.status === 200 && ok.body.crew.crew === 'Crew Victor Peacocks' && ok.body.crew.name_status === 'pending', JSON.stringify(ok.body));
  const q = (await call('GET', '/api/prom/review-names')).body.crews;
  assert(q.some((c) => c.crew === 'Crew Victor Peacocks' && c.driver === 'Ivy'), JSON.stringify(q));
});

await test('a pending name shows as the crew code in public, until staff approve it', async () => {
  const crew = (await call('GET', '/api/prom/review-names')).body.crews.find((c) => c.crew === 'Crew Victor Peacocks');
  const prev = await call('GET', '/api/prom/crew?code=' + crew.code);
  assert(prev.body.crew.name_status === 'pending');
  const okd = await call('POST', '/api/prom/review-names', { event_id: crew.event_id, status: 'ok', by: 'Jess' });
  assert(okd.status === 200, JSON.stringify(okd.body));
  assert((await call('GET', '/api/prom/crew?code=' + crew.code)).body.crew.name_status === 'ok');
});

await test('rejecting a name gives the crew a generated one', async () => {
  const c = await call('POST', '/api/prom/crew', { ...p3, crew_name: 'Crew Questionable', leader: { first_name: 'Joy', phone: '585-555-0183' } });
  const r = await call('POST', '/api/prom/review-names', { event_id: c.body.crew.event_id, status: 'rejected', by: 'Jess' });
  assert(r.status === 200 && /^Crew \w+ \w+/.test(r.body.crew.crew) && r.body.crew.crew !== 'Crew Questionable', JSON.stringify(r.body));
});

await test('the driver can rename; the new name goes through the same checks', async () => {
  const c = await call('POST', '/api/prom/crew', { ...p3, leader: { first_name: 'Kai', phone: '585-555-0184' } });
  assert(c.status === 200 && /^Crew /.test(c.body.crew.crew) && c.body.crew.name_status === 'ok', 'no name given should generate one');
  const driver = c.body.crew.members.find((m) => m.role === 'Driver').code;
  assert((await call('POST', '/api/prom/name', { code: driver, name: 'Crew Weed' })).status === 400);
  assert((await call('POST', '/api/prom/name', { code: driver, name: 'Crew Neon Panthers' })).status === 409);
  const r = await call('POST', '/api/prom/name', { code: driver, name: 'Kai and the Comets' });
  assert(r.status === 200 && r.body.crew.crew === 'Crew Kai and the Comets' && r.body.crew.name_status === 'pending', JSON.stringify(r.body));
});

await test('the name review needs the staff secret off localhost', async () => {
  const strict = await apiFromEnv({ ...process.env, LOCAL_DB_DIR: 'memory', CRON_SECRET: '', STAFF_SECRET: 'staff-pass' });
  const r1 = await strict(new Request('https://shop.example/api/prom/review-names'));
  const r2 = await strict(new Request('https://shop.example/api/prom/review-names', { headers: { authorization: 'Bearer staff-pass' } }));
  assert(r1.status === 401 && r2.status === 200, r1.status + ' ' + r2.status);
});

await test('when a rider leaves, their points go with them', async () => {
  const cal = sun.members.find((m) => m.name === 'Cal').code;
  await call('POST', '/api/prom/leave', { code: cal });
  const m = await missionOf(sun.code);
  // down to 2 in the car (the Bug, 50 instead of 150), and loses 25 (player) + 250 (2nd place)
  assert(m.points === 725 && m.ride.name === 'The Bug' && m.discount === 14, m.points + ' ' + m.ride.name + ' ' + m.discount);
});

await test('the sync can\'t be triggered from outside without the secret', async () => {
  const strict = await apiFromEnv({ ...process.env, LOCAL_DB_DIR: 'memory', CRON_SECRET: 's3cret' });
  const r1 = await strict(new Request('https://shop.example/api/sync/run'));
  const r2 = await strict(new Request('https://shop.example/api/sync/run', { headers: { authorization: 'Bearer s3cret' } }));
  assert(r1.status === 401 && r2.status === 200, r1.status + ' ' + r2.status);
});

await test('if BridalLive is down, the booking still succeeds and the push waits in the outbox', async () => {
  const real = bl.createAppointment;
  bl.createAppointment = async () => { throw new Error('BridalLive timed out'); };
  const s2 = (await call('GET', `/api/schedule/slots?kind=consult&date=${sat}`)).body.slots[0];
  const r = await call('POST', '/api/schedule/book', { kind: 'consult', starts_at: s2.starts_at, customer: { first_name: 'Claire', email: 'claire@example.com' } });
  assert(r.status === 200, JSON.stringify(r.body));
  const q = await sql(`select status, last_error from outbox where topic = 'appointment.created' and payload->>'appointment_id' = $1`, [String(r.body.booking.id)]);
  assert(q[0].status === 'failed' && /timed out/.test(q[0].last_error), JSON.stringify(q));
  bl.createAppointment = real;
  await sql(`update outbox set next_attempt_at = now() where status = 'failed'`);
  await call('GET', '/api/sync/run');
  const q2 = await sql(`select status from outbox where topic = 'appointment.created' and payload->>'appointment_id' = $1`, [String(r.body.booking.id)]);
  assert(q2[0].status === 'done', 'retry did not go through: ' + q2[0].status);
});


console.log('Customer accounts (order status)');
// On localhost with no Supabase project set, "dev:<email>" stands in for a verified sign-in.
const acct = async (method, path, who, body, host = 'http://localhost') => {
  const r = await api(new Request(host + path, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: 'Bearer dev:' + who } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, body: await r.json() };
};
await sql(`insert into customers (first_name, last_name, email, phone) values ('Ravi', 'Patel', 'ravi@example.com', '+15855550111'), ('Omar', 'Haddad', 'omar@example.com', null)`);
const [ravi] = await sql(`select id from customers where email = 'ravi@example.com'`);
const [omar] = await sql(`select id from customers where email = 'omar@example.com'`);
const [wed] = await sql(`insert into events (event_kind, title, event_date, lead_customer_id) values ('wedding', 'Haddad & Rossi', current_date + 60, $1) returning id`, [omar.id]);
const [mRavi] = await sql(`insert into party_members (event_id, customer_id, display_name, party_role, member_status) values ($1, $2, 'Ravi Patel', 'Groomsman', 'measured') returning id`, [wed.id, ravi.id]);
const [mOmar] = await sql(`insert into party_members (event_id, customer_id, display_name, party_role, member_status) values ($1, $2, 'Omar Haddad', 'Groom', 'paid') returning id`, [wed.id, omar.id]);
const [ord] = await sql(`insert into orders (order_number, order_kind, customer_id, event_id, order_status, pickup_on) values ('W-5001', 'wedding_rental', $1, $2, 'placed', current_date + 57) returning id`, [omar.id, wed.id]);
await sql(`insert into order_lines (order_id, party_member_id, piece, size_requested, line_kind, price) values
  ($1, $2, 'coat', '40R', 'rent', 120), ($1, $2, 'pants', '32x32', 'rent', 60), ($1, $3, 'coat', '44L', 'rent', 120), ($1, $3, 'pants', '36x34', 'rent', 60)`, [ord.id, mRavi.id, mOmar.id]);
await sql(`insert into payments (order_id, party_member_id, payer_customer_id, payment_kind, amount, paid_at) values ($1, $2, $3, 'deposit', 50, now()), ($1, $4, $5, 'deposit', 180, now())`, [ord.id, mRavi.id, ravi.id, mOmar.id, omar.id]);

await test('the sign-in page is told sign-in is off, with a stand-in on localhost only', async () => {
  const a = await acct('GET', '/api/account/config');
  assert(a.status === 200 && a.body.live === false && a.body.dev === true && a.body.key === null, JSON.stringify(a.body));
  const b = await acct('GET', '/api/account/config', null, null, 'https://incognito.example');
  assert(b.body.dev === false, JSON.stringify(b.body));
});
await test('no sign-in, no orders; and the stand-in sign-in is refused off localhost', async () => {
  assert((await acct('GET', '/api/account/me')).status === 401);
  assert((await acct('GET', '/api/account/me', 'ravi@example.com', null, 'https://incognito.example')).status === 401);
  assert((await acct('GET', '/api/account/me', 'not-an-email')).status === 401);
});
await test('signing in with the email on file finds that customer and their order', async () => {
  const r = await acct('GET', '/api/account/me', 'Ravi@Example.com');
  assert(r.status === 200 && r.body.customer.first_name === 'Ravi', JSON.stringify(r.body).slice(0, 300));
  const [c] = await sql(`select auth_user_id from customers where id = $1`, [ravi.id]);
  assert(c.auth_user_id, 'account not tied to the customer');
  assert(r.body.orders.length === 1 && r.body.orders[0].number === 'W-5001' && r.body.orders[0].event === 'Haddad & Rossi', JSON.stringify(r.body.orders));
});
await test('on a shared wedding order he sees his own pieces, payments and balance only', async () => {
  const o = (await acct('GET', '/api/account/me', 'ravi@example.com')).body.orders[0];
  assert(o.lines.length === 2 && o.lines.map((l) => l.size).join() === '40R,32x32', JSON.stringify(o.lines));
  assert(o.total === 180 && o.paid === 50 && o.balance === 130, JSON.stringify([o.total, o.paid, o.balance]));
});
await test('he sees his wedding and his own progress in it', async () => {
  const e = (await acct('GET', '/api/account/me', 'ravi@example.com')).body.events;
  assert(e.length === 1 && e[0].title === 'Haddad & Rossi' && e[0].role === 'Groomsman' && e[0].my_status === 'measured' && e[0].lead === false, JSON.stringify(e));
});
await test('a booked visit shows under the account that booked it', async () => {
  const day = next(4, 10);
  const open = (await call('GET', `/api/schedule/slots?kind=consult&date=${day}`)).body.slots;
  const b = await call('POST', '/api/schedule/book', { kind: 'consult', starts_at: open[0].starts_at, customer: { first_name: 'Ravi', last_name: 'Patel', email: 'ravi@example.com' } });
  assert(b.status === 200 && b.body.ok, JSON.stringify(b.body));
  const r = await acct('GET', '/api/account/me', 'ravi@example.com');
  assert(r.status === 200 && r.body.visits.length === 1 && r.body.visits[0].label && r.body.visits[0].starts_at, JSON.stringify(r.body.visits));
});
await test('a new email gets an empty account, not somebody else\'s orders', async () => {
  const r = await acct('GET', '/api/account/me', 'newperson@example.com');
  assert(r.status === 200 && r.body.orders.length === 0 && r.body.events.length === 0 && r.body.customer.email === 'newperson@example.com', JSON.stringify(r.body));
  const again = await acct('GET', '/api/account/me', 'newperson@example.com');
  const n = await sql(`select count(*)::int n from customers where email = 'newperson@example.com'`);
  assert(again.status === 200 && n[0].n === 1, 'signing in twice made ' + n[0].n + ' customers');
});
await test('a shipping address is saved, replaced on the next save, and a bad ZIP is refused', async () => {
  const bad = await acct('POST', '/api/account/address', 'ravi@example.com', { recipient: 'Ravi Patel', line1: '12 Elm St', city: 'Penfield', region: 'ny', postal_code: '1452' });
  assert(bad.status === 400 && /ZIP/.test(bad.body.message), JSON.stringify(bad.body));
  const a = await acct('POST', '/api/account/address', 'ravi@example.com', { recipient: 'Ravi Patel', line1: '12 Elm St', city: 'Penfield', region: 'ny', postal_code: '14526' });
  assert(a.status === 200 && a.body.address.region === 'NY', JSON.stringify(a.body));
  await acct('POST', '/api/account/address', 'ravi@example.com', { recipient: 'Ravi Patel', line1: '40 Oak Ave', city: 'Webster', region: 'NY', postal_code: '14580' });
  const me = await acct('GET', '/api/account/me', 'ravi@example.com');
  const n = await sql(`select count(*)::int n from customer_addresses where customer_id = $1`, [ravi.id]);
  assert(me.body.address.line1 === '40 Oak Ave' && n[0].n === 1, JSON.stringify(me.body.address));
});
await test('asking to pay says what is owed, and nothing is owed on an empty account', async () => {
  const p = await acct('POST', '/api/account/pay', 'ravi@example.com');
  assert(p.status === 200 && p.body.owed === 130 && (p.body.url || p.body.message), JSON.stringify(p.body));
  const none = await acct('POST', '/api/account/pay', 'newperson@example.com');
  assert(none.body.owed === 0, JSON.stringify(none.body));
});

console.log((failed ? 'FAILED ' : 'All passed: ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
