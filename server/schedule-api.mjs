// The scheduling API the website calls.
//
//   GET  /api/schedule/types                            kinds of visit people can book online
//   GET  /api/schedule/days?kind=&from=&to=&size=       days with open times, for a month calendar
//   GET  /api/schedule/slots?kind=&date=&size=          open times on one day
//   POST /api/schedule/book    { kind, starts_at, party_size, customer: { first_name, last_name, email, phone },
//                                event_id?, attendee_member_ids?, notes? }
//   POST /api/schedule/cancel  { id, email }
//   GET|POST /api/sync/run     runs the BridalLive sync (Vercel cron; needs CRON_SECRET)
//
// Where open times come from (SCHEDULE_MODE):
//   'local' (default)  our database's rules (hours, shifts, skills, rooms). Each booking is
//                      copied into BridalLive by the sync, and BridalLive counter bookings are
//                      pulled back in so they block the same times here.
//   'bridallive'       BridalLive's own scheduler gives the open times and takes the booking;
//                      we keep a linked copy for wedding-party tracking.
import { processOutbox, pullAppointments, runSync } from './sync.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function createScheduleApi({ db, bl, map = {}, env = process.env, ig = null }) {
  const tz = env.SHOP_TZ || 'America/New_York';
  const mode = env.SCHEDULE_MODE === 'bridallive' && bl ? 'bridallive' : 'local';
  const step = Number(env.SLOT_STEP_MINUTES || 30);
  const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' });

  const slotOut = (s) => ({ starts_at: new Date(s.starts_at).toISOString(), ends_at: new Date(s.ends_at).toISOString(), time: timeFmt.format(new Date(s.starts_at)), options: s.options });

  async function slots(kind, date, size) {
    if (mode === 'local') return (await db.rpc('available_slots', { p_kind: kind, p_from: date, p_to: date, p_party: size, p_step: step })).map(slotOut);
    // BridalLive mode. VERIFY the shape of getAvailableAppointments' answer against QA.
    const typeId = await db.rpc('external_id_of', { p_system: 'bridallive', p_entity: 'appointment_type', p_local: kind });
    if (!typeId) throw Object.assign(new Error('That kind of visit isn’t linked to BridalLive yet.'), { status: 503 });
    const list = await bl.availableAppointments(typeId, date);
    return (list || []).map((a) => {
      const start = localToInstant(String(a.startDateTime).replace(' ', 'T').slice(0, 19), tz);
      const mins = a.duration || 30;
      return { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + mins * 6e4).toISOString(), time: timeFmt.format(start), options: 1 };
    });
  }

  async function book(body) {
    const c = body.customer || {};
    const customer = { first_name: clean(c.first_name, 60), last_name: clean(c.last_name, 60), email: clean(c.email, 120).toLowerCase(), phone: phoneE164(c.phone) };
    if (!customer.first_name) return fail(400, 'Please add your name.');
    if (!customer.phone && !EMAIL.test(customer.email)) return fail(400, 'Please add a mobile number or an email so we can confirm.');
    if (customer.email && !EMAIL.test(customer.email)) return fail(400, 'That email doesn’t look right.');
    const startsAt = new Date(body.starts_at);
    if (isNaN(startsAt)) return fail(400, 'Please pick a time.');
    const p = {
      kind: clean(body.kind, 40), starts_at: startsAt.toISOString(), party_size: clampInt(body.party_size, 1, 40, 1),
      customer, event_id: body.event_id ? Number(body.event_id) : null,
      attendee_member_ids: Array.isArray(body.attendee_member_ids) ? body.attendee_member_ids.map(Number).filter(Boolean).slice(0, 40) : [],
      notes: clean(body.notes, 500) || null, via: 'web'
    };

    let booking;
    if (mode === 'local') {
      // Bring in anything booked at BridalLive's counter that day since the last sync, so the
      // database's double-booking rules see it. If BridalLive doesn't answer, book anyway: the
      // sync flags any clash for the shop.
      if (bl) {
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(startsAt);
        try { await pullAppointments(db, bl, env, { from: day, to: day }); } catch (e) { console.error('[schedule] fresh BridalLive check failed:', e.message); }
      }
      booking = await db.rpc('book_appointment', { p });
      // Push it to BridalLive and send the confirmation now, rather than waiting for the next sync.
      // If that fails, the outbox keeps it and the scheduled sync retries.
      try { await processOutbox({ db, bl, env, map, limit: 5 }); } catch (e) { console.error('[schedule] quick sync failed:', e.message); }
    } else {
      // BridalLive mode: BridalLive takes the booking, then we bring it in. VERIFY field names.
      const typeId = await db.rpc('external_id_of', { p_system: 'bridallive', p_entity: 'appointment_type', p_local: p.kind });
      const made = await bl.scheduleAppointment({
        appointmentTypeId: Number(typeId), startDateTimeStr: instantToLocal(startsAt, tz), numberOfPeople: String(p.party_size),
        firstName: customer.first_name, lastName: customer.last_name, email: customer.email, phone: customer.phone, notes: p.notes, smsOptIn: !!customer.phone
      });
      const r = await db.rpc('import_external_appointment', { p: { external_id: String(made.id), kind: p.kind, starts_at: p.starts_at, minutes: made.duration, status: 'booked', customer, notes: p.notes } });
      booking = await db.rpc('appointment_json', { p_id: r.id });
    }
    const at = new Date(booking.starts_at);
    return ok({ ok: true, booking: {
      id: booking.id, kind: booking.kind, label: booking.label, starts_at: at.toISOString(), minutes: booking.minutes,
      date: dayFmt.format(at), time: timeFmt.format(at),
      with: booking.staff ? String(booking.staff.name).split(' ')[0] : null, room: booking.room ? booking.room.name : null
    } });
  }

  async function cancel(body) {
    const id = Number(body.id);
    const a = id && await db.rpc('appointment_for_push', { p_id: id });
    // Only the person who booked can cancel through the website.
    if (!a || !a.customer || !a.customer.email || a.customer.email.toLowerCase() !== String(body.email || '').trim().toLowerCase()) return fail(404, 'Booking not found.');
    await db.rpc('cancel_appointment', { p_id: id, p_reason: 'Cancelled on the website' });
    try { await processOutbox({ db, bl, env, map, limit: 5 }); } catch { /* the scheduled sync retries */ }
    return ok({ ok: true });
  }

  function cronAllowed(req) {
    const secret = env.CRON_SECRET;
    if (!secret) return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(req.url);  // no secret: local only
    return req.headers.get('authorization') === 'Bearer ' + secret;
  }

  return async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/schedule/') && !path.startsWith('/api/sync/')) return null;
    if (!db) return fail(503, 'Booking isn’t switched on yet. Please call the shop to book.');
    const q = url.searchParams;
    try {
      if (path === '/api/schedule/types' && req.method === 'GET') return ok({ ok: true, mode, types: await db.rpc('bookable_types') });
      if (path === '/api/schedule/days' && req.method === 'GET') {
        const from = q.get('from'), to = q.get('to');
        if (!DAY.test(from || '') || !DAY.test(to || '') || (new Date(to) - new Date(from)) / 864e5 > 62 || to < from) return fail(400, 'Ask for up to two months at a time.');
        const size = clampInt(q.get('size'), 1, 40, 1);
        if (mode === 'local') {
          const days = await db.rpc('available_days', { p_kind: q.get('kind'), p_from: from, p_to: to, p_party: size });
          return ok({ ok: true, days: days.map((d) => ({ date: typeof d.day === 'string' ? d.day.slice(0, 10) : new Date(d.day).toISOString().slice(0, 10), slots: d.slots })) });
        }
        const out = [];
        for (let d = new Date(from + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 864e5)) {
          const n = (await slots(q.get('kind'), d.toISOString().slice(0, 10), size)).length;
          if (n) out.push({ date: d.toISOString().slice(0, 10), slots: n });
        }
        return ok({ ok: true, days: out });
      }
      if (path === '/api/schedule/slots' && req.method === 'GET') {
        if (!DAY.test(q.get('date') || '')) return fail(400, 'Pick a day.');
        return ok({ ok: true, slots: await slots(q.get('kind'), q.get('date'), clampInt(q.get('size'), 1, 40, 1)) });
      }
      if (path === '/api/schedule/book' && req.method === 'POST') return await book(await req.json().catch(() => ({})));
      if (path === '/api/schedule/cancel' && req.method === 'POST') return await cancel(await req.json().catch(() => ({})));
      if (path === '/api/sync/run' && (req.method === 'GET' || req.method === 'POST')) {
        if (!cronAllowed(req)) return fail(401, 'Not allowed.');
        return ok(await runSync({ db, bl, map, env, ig }));
      }
      return fail(404, 'Not found.');
    } catch (e) {
      const known = { slot_taken: 409, already_booked: 409, too_many_people: 400, unknown_kind: 400, missing_time: 400, not_cancellable: 409, not_movable: 409 };
      if (known[e.code]) return fail(known[e.code], e.hint || friendly[e.code] || 'That didn’t work. Please try another time.', { code: e.code });
      console.error('[schedule]', e);
      return fail(e.status === 503 ? 503 : 502, 'Booking is having trouble right now. Please try again, or call the shop.');
    }
  };
}

const friendly = { slot_taken: 'That time was just booked. Please pick another.', unknown_kind: 'Please pick what the visit is for.', not_cancellable: 'That booking can’t be cancelled online. Please call the shop.' };

function ok(data) { return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); }
function fail(status, message, extra = {}) { return new Response(JSON.stringify({ ok: false, message, ...extra }), { status, headers: { 'content-type': 'application/json' } }); }
function clean(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
function clampInt(v, lo, hi, dflt) { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
function phoneE164(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return d.length >= 8 ? '+' + d : null;
}

// Shop-local wall time ("2026-12-05T10:30:00") to an instant, and back, for the shop's time zone.
export function localToInstant(local, tz) {
  const guess = new Date(local + 'Z');
  const off = (d) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).reduce((a, x) => (a[x.type] = x.value, a), {});
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - d.getTime(); };
  let t = guess.getTime() - off(guess);
  t = guess.getTime() - off(new Date(t));
  return new Date(t);
}
export function instantToLocal(d, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).reduce((a, x) => (a[x.type] = x.value, a), {});
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second;
}
