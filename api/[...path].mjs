// Vercel entry for the whole API (server/index.mjs): /api/shop/*, /api/schedule/*, /api/sync/*.
// Without BridalLive keys it uses the stand-in BridalLive; without Supabase keys, booking is off
// unless the local database tooling is bundled.
import { apiFromEnv } from '../server/index.mjs';

let api = null;
async function handle(request) {
  api = api || await apiFromEnv();
  return (await api(request)) || new Response('Not found', { status: 404 });
}
export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
