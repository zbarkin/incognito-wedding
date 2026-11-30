// Applies supabase/migrations/*.sql in order to a Postgres, recording each in _migrations.
// Used by scripts/db-migrate.mjs (the command) and by the tests.
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function migrate(connectionString, { seed = false, log = console.log } = {}) {
  const local = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(connectionString);
  const client = new pg.Client({ connectionString, ssl: local || /sslmode=disable/.test(connectionString) ? false : { rejectUnauthorized: true } });
  await client.connect();
  try {
    await client.query('create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await client.query('select name from _migrations')).rows.map((r) => r.name));
    const fresh = done.size === 0;
    const files = (await readdir(join(root, 'supabase', 'migrations'))).filter((f) => f.endsWith('.sql')).sort();
    let applied = 0;
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(join(root, 'supabase', 'migrations', f), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into _migrations (name) values ($1)', [f]);
        await client.query('commit');
        log('applied ' + f); applied++;
      } catch (e) {
        await client.query('rollback');
        throw new Error(f + ': ' + e.message);
      }
    }
    if (seed && fresh) { await client.query(await readFile(join(root, 'supabase', 'seed.sql'), 'utf8')); log('loaded seed.sql'); }
    else if (seed) log('seed.sql skipped: this database already had migrations, so it isn’t fresh');
    log(applied ? applied + ' migration(s) applied' : 'up to date');
    return applied;
  } finally {
    await client.end();
  }
}
