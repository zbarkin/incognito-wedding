// Applies supabase/migrations/*.sql, in order, to the Postgres at DATABASE_URL: Neon now,
// Supabase later. Each file runs in its own transaction and is recorded in _migrations, so
// running this again only applies what's new.
//
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs           apply new migrations
//   DATABASE_URL=postgres://... node scripts/db-migrate.mjs --seed    also load supabase/seed.sql on a fresh database
//   node scripts/db-migrate.mjs --status                               list what's applied (uses .env)
//
// Use the provider's direct (unpooled) connection string for migrations.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from '../db/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(join(root, '.env')); } catch { /* no .env */ }
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL (or DATABASE_URL_UNPOOLED) first.'); process.exit(1); }
const args = new Set(process.argv.slice(2));

if (args.has('--status')) {
  const c = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1|sslmode=disable/.test(url) ? false : { rejectUnauthorized: true } });
  await c.connect();
  const r = await c.query('select name, applied_at from _migrations order by name').catch(() => ({ rows: [] }));
  for (const x of r.rows) console.log(x.applied_at.toISOString().slice(0, 16) + '  ' + x.name);
  if (!r.rows.length) console.log('nothing applied yet');
  await c.end();
} else {
  await migrate(url, { seed: args.has('--seed') }).catch((e) => { console.error('Migration failed: ' + e.message); process.exit(1); });
}
