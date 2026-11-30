// A real Postgres running inside Node (PGlite), loaded with the same migrations Supabase runs.
// Used by the tests, and by the local preview server when no Supabase project is configured.
//
//   openLocalDb()                     in memory, fresh every time (tests)
//   openLocalDb({ dir: 'db/.data' })  saved to disk, migrations applied once (local preview)
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase');

export async function openLocalDb({ dir, seed = true } = {}) {
  const pg = new PGlite(dir ? { dataDir: dir, extensions: { btree_gist } } : { extensions: { btree_gist } });
  await pg.exec('create table if not exists _migrations (name text primary key, applied_at timestamptz default now())');
  const done = new Set((await pg.query('select name from _migrations')).rows.map((r) => r.name));
  const files = (await readdir(join(root, 'migrations'))).filter((f) => f.endsWith('.sql')).sort();
  let fresh = done.size === 0;
  for (const f of files) {
    if (done.has(f)) continue;
    await pg.transaction(async (tx) => {
      await tx.exec(await readFile(join(root, 'migrations', f), 'utf8'));
      await tx.query('insert into _migrations (name) values ($1)', [f]);
    });
  }
  if (seed && fresh) await pg.exec(await readFile(join(root, 'seed.sql'), 'utf8'));
  return pg;
}
