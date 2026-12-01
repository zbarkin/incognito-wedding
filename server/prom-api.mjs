// Prom crews.
//
//   POST /api/prom/crew   { leader: { first_name, phone, email? }, school, prom_date, venue, crew_name, logo, dress, riders: [first names] }
//                         starts a crew; the answer has the crew code to share and each rider's private invite code (driver only)
//   GET  /api/prom/crew?code=FLMG-4827   what a crew code leads to, before joining (first names only)
//   POST /api/prom/join   { crew_code | code, first_name, phone, email? }   join with the crew code, or take the seat a personal link holds
//   POST /api/prom/leave  { code }                              give the seat up (frees you to join another crew)
//   GET  /api/prom/mission?code=FLMG-4827   the crew's mission: steps, points, ride and discount
//   POST /api/prom/look   { code, look }    the driver (with their own invite code) sets the crew's look
//   POST /api/prom/suitup { code, score }   a rider's Suit Up score (with their invite code)
//   GET  /api/prom/suitup/top              Suit Up's top 10 across every crew (first names and crews only)
//
// Points come from what the records show, so they can't be typed in. Suit Up scores are sent by
// the game in the browser; a determined cheat could send a fake one, so the shop should check the
// top 10 before awarding anything big (or move scoring to the server later).
//
//   GET  /api/prom/names?school=&date=&n=5   fresh generated names, none already taken at that prom
//   POST /api/prom/name   { code, name }    the driver renames the crew
//   GET  /api/prom/review-names[?status=all]  custom names waiting for staff                (staff only)
//   POST /api/prom/review-names { event_id, status: 'ok'|'rejected', by? }  approve, or reject for a generated name (staff only)
//
// Each person can ride in one crew per prom (a school and its date); the database enforces it.
// Crew names are unique per prom. Generated names are fine straight away; custom names must pass
// the word filter (crew-names.mjs) and then wait for staff before they show anywhere public.

// The crew badges a driver can pick (drawn in the page).
export const LOGOS = ['flamingo', 'palm', 'sun', 'wave', 'star', 'dice'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

import { checkName, isGenerated, suggestNames, generateName } from './crew-names.mjs';

export function createPromApi({ db, env = process.env }) {
  function staffAllowed(req) {
    const secret = env.STAFF_SECRET;
    if (!secret) return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(req.url);
    return req.headers.get('authorization') === 'Bearer ' + secret;
  }
  // A typed or generated name, checked: { name, custom } or { error }.
  function vetName(raw, taken = []) {
    const t = String(raw || '').trim();
    if (!t) return { name: generateName(taken), custom: false };
    if (isGenerated(t)) return { name: t, custom: false };
    const c = checkName(t);
    if (!c.ok) return { error: c.reason };
    return { name: c.name, custom: !isGenerated(c.name) };
  }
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
        const school = clean(b.school, 80), prom_date = clean(b.prom_date, 10);
        const taken = /^\d{4}-\d{2}-\d{2}$/.test(prom_date) && school ? (await db.rpc('crew_names_at', { p_school: school, p_date: prom_date })) || [] : [];
        const nm = vetName(clean(b.crew_name, 60), taken);
        if (nm.error) return json(400, { ok: false, code: 'bad_name', message: nm.error });
        const crew = await db.rpc('create_prom_crew', { p: { leader, school, prom_date, venue: clean(b.venue, 120), crew_name: nm.name, custom: nm.custom, logo, dress: clean(b.dress, 30), riders } });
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
        // Their own player code, for the Suit Up game to send their score with.
        const you = await db.rpc('rider_code', { p_event: crew.event_id, c });
        return json(200, { ok: true, crew: publicCrew(crew), you: { code: you } });
      }
      if (path === '/api/prom/leave' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const crew = await db.rpc('leave_prom_crew', { p_code: clean(b.code, 20) });
        return json(200, { ok: true, crew: publicCrew(crew) });
      }
      if (path === '/api/prom/names' && req.method === 'GET') {
        const school = clean(url.searchParams.get('school'), 80), date = clean(url.searchParams.get('date'), 10);
        const taken = school && /^\d{4}-\d{2}-\d{2}$/.test(date) ? (await db.rpc('crew_names_at', { p_school: school, p_date: date })) || [] : [];
        const n = Math.max(1, Math.min(10, Number(url.searchParams.get('n')) || 5));
        return json(200, { ok: true, names: suggestNames(taken, n) });
      }
      if (path === '/api/prom/name' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const nm = vetName(clean(b.name, 60));
        if (nm.error) return json(400, { ok: false, code: 'bad_name', message: nm.error });
        return json(200, { ok: true, crew: publicCrew(await db.rpc('rename_crew', { p_code: clean(b.code, 20), p_name: nm.name, p_custom: nm.custom })) });
      }
      if (path === '/api/prom/review-names') {
        if (!staffAllowed(req)) return json(401, { ok: false, message: 'Not allowed.' });
        if (req.method === 'GET') {
          const st = url.searchParams.get('status');
          return json(200, { ok: true, crews: await db.rpc('crew_name_queue', { p_status: st === 'all' ? null : ['pending', 'ok', 'rejected'].includes(st) ? st : 'pending' }) });
        }
        if (req.method === 'POST') {
          const b = await req.json().catch(() => ({}));
          const id = Number(b.event_id);
          let replacement = null;
          if (b.status === 'rejected') {
            const all = await db.rpc('crew_name_queue', { p_status: null });
            const c = (all || []).find((x) => x.event_id === id);
            if (!c) return json(404, { ok: false, message: 'That crew isn’t here any more.' });
            replacement = generateName((await db.rpc('crew_names_at', { p_school: c.school, p_date: String(c.prom_date).slice(0, 10) })) || []);
          }
          const r = await db.rpc('review_crew_name', { p_event: id, p_status: b.status === 'rejected' ? 'rejected' : 'ok', p_replacement: replacement, p_by: b.by ? clean(b.by, 80) : null });
          return json(200, { ok: true, crew: r });
        }
      }
      // Your own seat, by your private player code.
      if (path === '/api/prom/me' && req.method === 'GET') {
        const me = await db.rpc('prom_me', { p_code: clean(url.searchParams.get('code'), 20) });
        if (!me) return json(404, { ok: false, code: 'not_found', message: 'We can’t find your seat.' });
        return json(200, { ok: true, me });
      }
      if (path === '/api/prom/mission' && req.method === 'GET') {
        const m = await db.rpc('crew_mission_by_code', { p_crew_code: clean(url.searchParams.get('code'), 20) });
        if (!m) return json(404, { ok: false, code: 'bad_code', message: 'We can’t find a crew with that code.' });
        return json(200, { ok: true, mission: m });
      }
      if (path === '/api/prom/look' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const look = readLook(b.look);
        if (!look || !look.name) return json(400, { ok: false, message: 'Pick a look first.' });
        return json(200, { ok: true, mission: await db.rpc('set_crew_look', { p_code: clean(b.code, 20), p_look: look }) });
      }
      if (path === '/api/prom/suitup' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        // Suit Up sends its time as a score out of 100,000 (100,000 minus the milliseconds), so faster is higher.
        // Nine pieces in under 2.5 seconds isn't humanly possible, so those are refused.
        const score = Math.round(Number(b.score));
        if (!Number.isFinite(score)) return json(400, { ok: false, message: 'No score to save.' });
        if (score > 97500) return json(400, { ok: false, code: 'bad_score', message: 'That time doesn’t look right. Play it again.' });
        return json(200, { ok: true, ...(await db.rpc('record_suit_up', { p_code: clean(b.code, 20), p_score: score })) });
      }
      if (path === '/api/prom/suitup/top' && req.method === 'GET') {
        return json(200, { ok: true, top: await db.rpc('suit_up_top', { p_limit: 10 }) });
      }
      return json(404, { ok: false, message: 'Not found.' });
    } catch (e) {
      const known = { name_taken: 409, bad_name: 400, not_found: 404, not_driver: 403, not_rider: 403, bad_score: 400, bad_code: 404, crew_full: 409, already_in_crew: 409, seat_taken: 409, bad_invite: 404, driver_cannot_leave: 409, missing_prom: 400, missing_leader: 400 };
      if (known[e.code]) return json(known[e.code], { ok: false, code: e.code, message: e.hint || 'That didn’t work.' });
      console.error('[prom]', e.message);
      return json(502, { ok: false, message: 'Crew sign-up is having trouble right now. Please try again, or call the shop.' });
    }
  };
}

// A look from the page: one of the shop's presets by name, or one built on the look page. Built looks
// keep only known options and #rrggbb colours, and are always called "Our own look" (no free-text name
// to moderate).
const HEX = /^#[0-9a-fA-F]{6}$/;
function readLook(o) {
  if (!o || typeof o !== 'object') return null;
  if (!o.custom) {
    const name = clean(o.name, 40);
    if (!name) return null;
    const out = { name };
    for (const k of ['jacket', 'vest']) if (o[k]) out[k] = clean(o[k], 40);
    if (o.lapel) out.lapel = clean(o.lapel, 20);
    return out;
  }
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const hex = (v, d) => (HEX.test(String(v || '')) ? String(v).toUpperCase() : d);
  return {
    name: 'Our own look', custom: true,
    kind: pick(o.kind, ['tux', 'suit'], 'tux'),
    jacket: hex(o.jacket, '#17131F'),
    lapel: pick(o.lapel, ['peak', 'shawl', 'notch'], 'peak'),
    lapelColor: hex(o.lapelColor, '#0A0A0B'),
    layer: pick(o.layer, ['vest', 'cummerbund', 'none'], 'none'),
    layerColor: hex(o.layerColor, '#0A0A0B'),
    neck: pick(o.neck, ['bow', 'long'], 'bow'),
    neckColor: hex(o.neckColor, '#0A0A0B'),
    pants: hex(o.pants, '#0A0A0B'),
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
