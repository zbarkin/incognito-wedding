// Customer accounts: the "Order status" page.
//
//   GET  /api/account/config    what the sign-in page needs: whether sign-in is switched on, where
//                               Supabase Auth lives, its public key, and which ways to sign in are on
//   GET  /api/account/me        the signed-in person's orders, payments, shipping, parties and visits
//   POST /api/account/address   { recipient, line1, line2, city, region, postal_code }  where to ship
//   POST /api/account/pay       a link to pay what's owed (BridalLive's Client Portal)
//
// Signing in happens between the browser and Supabase Auth (a code by email or text, Google,
// Apple). The browser then sends Supabase's access token here as "Authorization: Bearer ...".
// Every call asks Supabase who that token belongs to before touching the database, so a made-up
// or expired token gets nothing. The account is matched to a customer record only by an email
// or phone number that the sign-in itself verified.
//
// Environment:
//   SUPABASE_URL        the project's URL                      (public)
//   SUPABASE_ANON_KEY   its publishable / anon key             (public by design; never the service key)
//   AUTH_METHODS        which buttons to show, e.g. "email,google,apple,sms" (default "email")
//
// With no Supabase project set, sign-in is off. On localhost only, a stand-in sign-in
// ("dev:someone@example.com" as the token) lets the page be tried against the local database.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const METHODS = ['email', 'sms', 'google', 'apple'];

export function createAccountApi({ db, client, env = process.env, verify }) {
  const base = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || '';
  const live = !!(base && key);
  const methods = String(env.AUTH_METHODS || 'email').split(',').map((s) => s.trim().toLowerCase()).filter((m) => METHODS.includes(m));
  const isLocal = (req) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(req.url);
  const seen = new Map();   // token -> { user, until }: one check with Supabase covers a minute of calls

  // Who a token belongs to: { id, email, phone, first_name, last_name }, or null. Email and phone
  // are only filled in when the sign-in verified them.
  async function whoIs(req) {
    const h = req.headers.get('authorization') || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!token) return null;
    if (verify) return verify(token, req);
    if (!live) {
      if (!isLocal(req) || !token.startsWith('dev:')) return null;
      const email = token.slice(4).trim().toLowerCase();
      return EMAIL.test(email) ? { id: await uuidFrom(email), email, phone: null, first_name: null, last_name: null } : null;
    }
    const hit = seen.get(token);
    if (hit && hit.until > Date.now()) return hit.user;
    const r = await fetch(base + '/auth/v1/user', { headers: { apikey: key, authorization: 'Bearer ' + token } });
    if (!r.ok) return null;
    const u = await r.json().catch(() => null);
    if (!u || !u.id) return null;
    const meta = u.user_metadata || {};
    const full = String(meta.full_name || meta.name || '').trim();
    const user = {
      id: u.id,
      email: u.email && (u.email_confirmed_at || u.confirmed_at) ? String(u.email).toLowerCase() : null,
      phone: u.phone && u.phone_confirmed_at ? '+' + String(u.phone).replace(/\D/g, '') : null,
      first_name: clean(meta.given_name || full.split(' ')[0], 60) || null,
      last_name: clean(meta.family_name || full.split(' ').slice(1).join(' '), 60) || null
    };
    if (seen.size > 500) seen.clear();
    seen.set(token, { user, until: Date.now() + 60000 });
    return user;
  }

  async function status(user) {
    await db.rpc('account_link', { p_auth_user: user.id, p_email: user.email, p_phone: user.phone, p_first_name: user.first_name, p_last_name: user.last_name });
    const s = await db.rpc('account_status', { p_auth_user: user.id });
    for (const o of s.orders || []) {
      o.total = Number(o.total) || 0; o.paid = Number(o.paid) || 0;
      o.balance = Math.max(0, Math.round((o.total - o.paid) * 100) / 100);
      for (const l of o.lines || []) l.price = Number(l.price) || 0;
    }
    return s;
  }

  return async function handle(req) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/account/')) return null;
    const route = url.pathname.slice('/api/account/'.length);
    try {
      if (route === 'config' && req.method === 'GET') {
        return json(200, { ok: true, live, url: live ? base : null, key: live ? key : null, methods: live ? methods : [], dev: !live && !!db && isLocal(req) }, { 'cache-control': 'no-store' });
      }
      if (!db) return json(503, { ok: false, message: 'Order status isn’t switched on yet. Call the shop at (585) 586-7846 and we’ll look it up.' });
      const user = await whoIs(req);
      if (!user) return json(401, { ok: false, code: 'signed_out', message: 'Please sign in to see your orders.' });

      if (route === 'me' && req.method === 'GET') {
        return json(200, { ok: true, ...(await status(user)) }, { 'cache-control': 'no-store' });
      }
      if (route === 'address' && req.method === 'POST') {
        const b = await req.json().catch(() => ({})) || {};
        await db.rpc('account_link', { p_auth_user: user.id, p_email: user.email, p_phone: user.phone, p_first_name: user.first_name, p_last_name: user.last_name });
        const address = await db.rpc('account_save_address', {
          p_auth_user: user.id, p_recipient: clean(b.recipient, 80), p_line1: clean(b.line1, 120), p_line2: clean(b.line2, 120),
          p_city: clean(b.city, 60), p_region: clean(b.region, 2), p_postal_code: clean(b.postal_code, 10)
        });
        return json(200, { ok: true, address });
      }
      if (route === 'pay' && req.method === 'POST') {
        const s = await status(user);
        const owed = (s.orders || []).reduce((a, o) => a + o.balance, 0);
        if (!(owed > 0)) return json(200, { ok: true, owed: 0, message: 'Nothing is owed right now.' });
        const c = s.customer || {};
        const later = { ok: true, owed, message: 'We’ll email you a secure link to pay $' + owed.toFixed(2) + ' within one business day. Or call (585) 586-7846.' };
        if (!client || !c.email) return json(200, later);
        // The shop takes payment through BridalLive, so the link is the customer's page there.
        const contact = await client.findOrCreateContact({ firstName: c.first_name || '', lastName: c.last_name || '', email: c.email, phone: c.phone || '' });
        const portal = contact && await client.portalUrl(contact.id);
        if (!portal || !portal.url || (client.name === 'mock' && !portal.trxId)) return json(200, later);
        return json(200, { ok: true, owed, url: portal.url });
      }
      return json(404, { ok: false, message: 'Not found.' });
    } catch (e) {
      if (e.hint) return json(e.code === 'account_conflict' ? 409 : 400, { ok: false, code: e.code, message: e.hint });
      console.error('[account-api]', e);
      return json(502, { ok: false, message: 'We couldn’t load your account. Please try again, or call (585) 586-7846.' });
    }
  };
}

function json(status, data, headers = {}) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } }); }
function clean(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
// A stable id for the localhost stand-in sign-in, shaped like Supabase's account ids.
async function uuidFrom(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('dev-account:' + text)));
  const h = [...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
}
