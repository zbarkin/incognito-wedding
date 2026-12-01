// Photos Incognito is tagged in, for the Tagged bar (prom page and anywhere else the site wants it).
//
//   GET  /api/social/tagged?limit=24     approved posts, newest first (public; cached 5 minutes)
//   GET  /api/social/review[?status=]    the staff review queue, pending first        (staff only)
//   POST /api/social/review  { id, status: 'approved'|'hidden'|'pending', alt?, by? } (staff only)
//   POST /api/social/sync                pull tagged posts from Instagram now         (staff only)
// The scheduled sync (/api/sync/run) pulls them too.
//
// Instagram (Meta's Graph API, for a Business or Creator account linked to a Facebook Page):
//   IG_USER_ID        the shop's Instagram business account id
//   IG_ACCESS_TOKEN   a token for it (a System User token from Meta Business settings does not expire)
//   IG_GRAPH_VERSION  optional, e.g. 'v21.0'
// Without them, a stand-in returns the placeholder photos from docs/art/tagged, so the whole flow
// (pull, review, show) can be tried locally.
//
// Staff endpoints need  Authorization: Bearer <STAFF_SECRET>. With no STAFF_SECRET set they only
// answer on localhost. Posts are pulled in as 'pending' and never show until staff approve them.

export function instagramFromEnv(env = process.env) {
  if (env.IG_USER_ID && env.IG_ACCESS_TOKEN) return instagramClient(env);
  return mockInstagram();
}

export function instagramClient(env) {
  const version = env.IG_GRAPH_VERSION || 'v21.0';
  const fields = 'id,media_type,media_url,thumbnail_url,permalink,timestamp,username,caption';
  return {
    live: true,
    // Every post the account is tagged in, following Instagram's pages (at most `max`).
    async tagged(max = 200) {
      let url = 'https://graph.facebook.com/' + version + '/' + encodeURIComponent(env.IG_USER_ID) + '/tags?fields=' + fields + '&limit=50&access_token=' + encodeURIComponent(env.IG_ACCESS_TOKEN);
      const out = [];
      while (url && out.length < max) {
        const r = await fetch(url);
        const d = await r.json().catch(() => ({}));
        if (!r.ok || d.error) {
          const e = new Error('Instagram: ' + ((d.error && d.error.message) || r.status));
          e.status = 502;
          throw e;
        }
        out.push(...(d.data || []));
        url = d.paging && d.paging.next;
      }
      return out.slice(0, max).map((m) => ({
        network: 'instagram', external_id: String(m.id), media_type: m.media_type || null,
        media_url: m.media_url || null, thumb_url: m.thumbnail_url || null, permalink: m.permalink || null,
        username: m.username || null, caption: m.caption || null, posted_at: m.timestamp || null
      }));
    }
  };
}

function mockInstagram() {
  const people = ['jayden.r', 'tyler_m', 'andre.k', 'penfieldprom', 'sam.whit', 'luis.romero', 'maddie.c'];
  return {
    live: false,
    async tagged() {
      return people.map((u, i) => ({
        network: 'instagram', external_id: 'mock-' + (i + 1), media_type: 'IMAGE',
        media_url: '../art/tagged/tagged-' + (i + 1) + '.webp', thumb_url: null,
        permalink: 'https://www.instagram.com/', username: u,
        caption: 'Prom night, suited up at @incognitomenswear', posted_at: new Date(Date.now() - i * 864e5 * 3).toISOString()
      }));
    }
  };
}

// Pulls every tagged post in (new ones as 'pending'), refreshes the ones already here, and marks
// the ones that are no longer tagged.
export async function pullTagged(db, ig) {
  const posts = await ig.tagged();
  let added = 0;
  for (const p of posts) {
    if (!p.media_url && !p.thumb_url) continue;
    const r = await db.rpc('upsert_social_post', { p });
    if (r && r.new) added++;
  }
  const gone = await db.rpc('mark_social_gone', { p_network: 'instagram', p_seen: posts.map((p) => p.external_id) });
  return { seen: posts.length, added: added, gone: gone, live: ig.live };
}

export function createSocialApi({ db, ig, env = process.env }) {
  function staffAllowed(req) {
    const secret = env.STAFF_SECRET;
    if (!secret) return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(req.url);
    return req.headers.get('authorization') === 'Bearer ' + secret;
  }
  return async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/social/')) return null;
    if (!db) return json(503, { ok: false, message: 'The photo feed isn’t switched on yet.' });
    try {
      if (path === '/api/social/tagged' && req.method === 'GET') {
        const limit = Math.max(1, Math.min(60, Number(url.searchParams.get('limit')) || 24));
        return json(200, { ok: true, posts: await db.rpc('public_social_posts', { p_limit: limit }) }, 'public, max-age=300');
      }
      if (path === '/api/social/review' || path === '/api/social/sync') {
        if (!staffAllowed(req)) return json(401, { ok: false, message: 'Not allowed.' });
        if (path === '/api/social/sync' && req.method === 'POST') return json(200, { ok: true, ...(await pullTagged(db, ig)) });
        if (req.method === 'GET') {
          const st = url.searchParams.get('status');
          return json(200, { ok: true, live: ig.live, posts: await db.rpc('social_review_queue', { p_status: ['pending', 'approved', 'hidden'].includes(st) ? st : null }) });
        }
        if (req.method === 'POST') {
          const b = await req.json().catch(() => ({}));
          const r = await db.rpc('review_social_post', { p_id: Number(b.id), p_status: String(b.status || ''), p_by: b.by ? String(b.by) : null, p_alt: b.alt ? String(b.alt).slice(0, 300) : null });
          return json(200, { ok: true, post: r });
        }
      }
      return json(404, { ok: false, message: 'Not found.' });
    } catch (e) {
      if (e.code === 'not_found') return json(404, { ok: false, message: 'That post isn’t here any more.' });
      if (e.code === 'bad_status') return json(400, { ok: false, message: 'Pick approve or hide.' });
      console.error('[social]', e.message);
      return json(e.status === 502 ? 502 : 500, { ok: false, message: 'The photo feed is having trouble right now.' });
    }
  };
}

function json(status, data, cache = 'no-store') {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': cache } });
}
