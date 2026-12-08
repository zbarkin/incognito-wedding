// Puts the server together from the environment:
//   BridalLive  the real one when its keys are set, otherwise the stand-in (mock)
//   database    Supabase when its keys are set, otherwise the local Postgres (see server/db.mjs)
// and returns one handler for every /api/* route: the shop (/api/shop/*) and scheduling
// (/api/schedule/*, /api/sync/*), the Tagged photo feed (/api/social/*), prom crews (/api/prom/*), and customer accounts (/api/account/*).
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridalLiveClient } from './bridallive.mjs';
import { mockBridalLive } from './mock-bridallive.mjs';
import { createShopApi } from './shop-api.mjs';
import { createScheduleApi } from './schedule-api.mjs';
import { openDb } from './db.mjs';
import { createSocialApi, instagramFromEnv } from './social.mjs';
import { createPromApi } from './prom-api.mjs';
import { createAccountApi } from './account-api.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// Local keys live in .env at the repo root (git-ignored), e.g. BRIDALLIVE_API_KEY=...
try { process.loadEnvFile(join(here, '..', '.env')); } catch { /* no .env: mock mode */ }
const readJson = async (p, fallback) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return fallback; } };

async function parts(env) {
  // Our catalog: copy, photos and the list of sizes. In a deployed server, CATALOG_URL points at
  // the published catalog.json instead of the file.
  const loadCatalog = env.CATALOG_URL
    ? () => fetch(env.CATALOG_URL).then((r) => r.json())
    : () => readJson(join(here, '..', 'docs', 'shop', 'catalog.json'));
  const map = await readJson(join(here, 'bridallive-map.json'), {});
  const live = env.BRIDALLIVE_MODE === 'live' || (env.BRIDALLIVE_MODE !== 'mock' && env.BRIDALLIVE_API_KEY);
  const client = live ? bridalLiveClient(env) : mockBridalLive(await loadCatalog());
  console.log('[api] BridalLive: ' + (live ? client.base : 'mock (no account connected)'));
  return { loadCatalog, map, client };
}

export async function shopApiFromEnv(env = process.env) {
  const { loadCatalog, map, client } = await parts(env);
  return createShopApi({ loadCatalog, client, map, env });
}

export async function apiFromEnv(env = process.env) {
  const { loadCatalog, map, client } = await parts(env);
  const db = await openDb(env);
  console.log('[api] database: ' + (db ? db.kind : 'none (booking switched off)'));
  const shop = createShopApi({ loadCatalog, client, map, env });
  const ig = instagramFromEnv(env);
  console.log('[api] Instagram: ' + (ig.live ? 'connected' : 'stand-in (no account connected)'));
  const schedule = createScheduleApi({ db, bl: client, map, env, ig });
  const social = createSocialApi({ db, ig, env });
  const prom = createPromApi({ db, env });
  const account = createAccountApi({ db, client, env });
  const handler = async (req) => (await shop(req)) || (await schedule(req)) || (await social(req)) || (await prom(req)) || (await account(req));
  handler.db = db;
  handler.bl = client;
  handler.ig = ig;
  return handler;
}
