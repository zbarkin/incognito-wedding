// Prom crews.
//
//   POST /api/prom/crew   { leader: { first_name, phone, email? }, school, prom_date, venue, crew_name, logo, dress, riders: [first names] }
//                         starts a crew; the answer has the crew code to share and each rider's private invite code (driver only)
//   GET  /api/prom/crew?code=FLMG-4827   what a crew code leads to, before joining (first names only)
//   POST /api/prom/join   { crew_code | code, first_name, phone, email? }   join with the crew code, or take the seat a personal link holds
//   POST /api/prom/leave  { code }                              give the seat up (frees you to join another crew)
//
// Each person can ride in one crew per prom (a school and its date); the database enforces it.

// The crew badges a driver can pick (drawn in the page).
export const LOGOS = ['flamingo', 'palm', 'sun', 'wave', 'star', 'dice'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function createPromApi({ db }) {
  return async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/prom/')) return null;
    if (!db) return json(503, { ok: false, message: 'Crew sign-up isn’t switched on yet. Call the shop and we’ll set you up.' });
    try {
      if (path === '/api/prom/crew' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const leader = person(b.leader || {});
        if (!leader.first_name) return json(400, { ok: false, message: 'Add your first name.' });
        if (!leader.phone && !leader.email) return json(400, { ok: false, message: 'Add your mobile so we can text your crew’s links.' });
        const riders = Array.isArray(b.riders) ? b.riders.map((r) => clean(r, 40)).filter(Boolean).slice(0, 30) : [];
        const logo = LOGOS.includes(b.logo) ? b.logo : null;
        const crew = await db.rpc('create_prom_crew', { p: { leader, school: clean(b.school, 80), prom_date: clean(b.prom_date, 10), venue: clean(b.venue, 120), crew_name: clean(b.crew_name, 60), logo, dress: clean(b.dress, 30), riders } });
        return json(200, { ok: true, crew });
      }
      if (path === '/api/prom/crew' && req.method === 'GET') {
        const crew = await db.rpc('crew_preview', { p_crew_code: clean(url.searchParams.get('code'), 20) });
        if (!crew) return json(404, { ok: false, code: 'bad_code', message: 'We can’t find a crew with that code. Check it with your driver.' });
        return json(200, { ok: true, crew });
      }
      if (path === '/api/prom/join' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const c = person(b);
        if (!c.first_name || (!c.phone && !c.email)) return json(400, { ok: false, message: 'Add your first name and mobile.' });
        const crew = b.crew_code
          ? await db.rpc('join_crew_by_code', { p_crew_code: clean(b.crew_code, 20), c })
          : await db.rpc('join_prom_crew', { p_code: clean(b.code, 20), c });
        return json(200, { ok: true, crew: publicCrew(crew) });
      }
      if (path === '/api/prom/leave' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const crew = await db.rpc('leave_prom_crew', { p_code: clean(b.code, 20) });
        return json(200, { ok: true, crew: publicCrew(crew) });
      }
      return json(404, { ok: false, message: 'Not found.' });
    } catch (e) {
      const known = { bad_code: 404, crew_full: 409, already_in_crew: 409, seat_taken: 409, bad_invite: 404, driver_cannot_leave: 409, missing_prom: 400, missing_leader: 400 };
      if (known[e.code]) return json(known[e.code], { ok: false, code: e.code, message: e.hint || 'That didn’t work.' });
      console.error('[prom]', e.message);
      return json(502, { ok: false, message: 'Crew sign-up is having trouble right now. Please try again, or call the shop.' });
    }
  };
}

// Other riders' links stay private: only the driver gets them, when the crew is made.
function publicCrew(c) {
  if (!c) return c;
  return Object.assign({}, c, { members: (c.members || []).map((m) => ({ name: m.name, role: m.role, joined: m.joined })) });
}
function person(o) {
  const email = clean(o.email, 120).toLowerCase();
  return { first_name: clean(o.first_name, 40), last_name: clean(o.last_name, 60), phone: phoneE164(o.phone), email: EMAIL.test(email) ? email : '' };
}
function clean(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
function phoneE164(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return d.length >= 8 ? '+' + d : '';
}
function json(status, data) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
