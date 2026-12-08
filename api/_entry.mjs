// Shared Vercel entry for the API (server/index.mjs). Vercel routes each area through its own
// catch-all file (api/shop/, api/schedule/, api/sync/, api/social/, api/prom/, api/account/); all of them land here.
import { apiFromEnv } from '../server/index.mjs';

let api = null;
export async function handle(request) {
  api = api || await apiFromEnv();
  return (await api(request)) || new Response('Not found', { status: 404 });
}
