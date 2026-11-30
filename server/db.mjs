// The server's way into the database. One call, db.rpc(name, args), runs a database function
// with named arguments, so the rest of the server doesn't care which database it is:
//
//   Postgres  when DATABASE_URL is set: a normal Postgres connection. This is the main path, and
//             the same code for Neon today and Supabase later: moving is a new DATABASE_URL.
//             Use the provider's pooled connection string (Neon "-pooler", Supabase "Supavisor").
//   Supabase  when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set instead: functions are
//             called through Supabase's REST API (no direct connection needed).
//   local     otherwise, when the local tooling is installed (cd db && npm install): a real
//             Postgres inside Node, saved in db/.data, with the same migrations.
//
// Database errors come back as Error with .code (the message the function raised, e.g.
// 'slot_taken') and .hint (a sentence for the customer).
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export async function openDb(env = process.env) {
  if (env.DATABASE_URL) return pgDb(env.DATABASE_URL, env);
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return supabaseDb(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  try {
    const { openLocalDb } = await import('../db/local.mjs');
    const dir = env.LOCAL_DB_DIR || join(here, '..', 'db', '.data');
    return localDb(await openLocalDb({ dir: dir === 'memory' ? undefined : dir }));
  } catch (e) {
    if (env.DEBUG) console.error('[db] local database unavailable:', e.message);
    return null;
  }
}

// Builds "select * from fn(a => $1, b => $2)" for a database function and its named arguments.
function callSql(name, args) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('bad function name');
  const keys = Object.keys(args);
  for (const k of keys) if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error('bad argument name');
  const params = keys.map((k) => { const v = args[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
  return { text: 'select * from ' + name + '(' + keys.map((k, i) => k + ' => $' + (i + 1)).join(', ') + ')', params };
}
// A function returning one value comes back as one row with one column named after it.
function unwrap(name, fields, rows) {
  if (fields.length === 1 && fields[0].name === name) return rows.length ? rows[0][name] : null;
  return rows;
}

async function pgDb(url, env) {
  const { default: pg } = await import('pg');
  // Dates stay as 'YYYY-MM-DD' text, as the local database returns them, rather than becoming
  // midnight-UTC Date objects that shift a day in some time zones.
  pg.types.setTypeParser(1082, (v) => v);
  const local = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(env.DATABASE_POOL_MAX || 3),            // serverless: a few connections per instance, through the provider's pooler
    idleTimeoutMillis: 10000,
    ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: env.DATABASE_SSL_STRICT !== '0' }
  });
  return {
    kind: 'postgres',
    pool,
    async rpc(name, args = {}) {
      const { text, params } = callSql(name, args);
      try {
        const res = await pool.query(text, params);
        return unwrap(name, res.fields, res.rows);
      } catch (e) {
        throw dbError(e.message, e.hint, 400);
      }
    },
    close: () => pool.end()
  };
}

function supabaseDb(url, key) {
  const base = url.replace(/\/$/, '') + '/rest/v1/rpc/';
  // Legacy service_role keys are JWTs and go in Authorization too; new sb_secret_ keys go in apikey only.
  const headers = { apikey: key, 'content-type': 'application/json' };
  if (/^eyJ/.test(key)) headers.authorization = 'Bearer ' + key;
  return {
    kind: 'supabase',
    async rpc(name, args = {}) {
      const r = await fetch(base + name, {
        method: 'POST',
        headers,
        body: JSON.stringify(args)
      });
      const text = await r.text();
      const data = text ? JSON.parse(text) : null;
      if (!r.ok) throw dbError(data && data.message, data && data.hint, r.status);
      return data;
    }
  };
}

function localDb(pg) {
  return {
    kind: 'local',
    pg,
    async rpc(name, args = {}) {
      const { text, params } = callSql(name, args);
      try {
        const res = await pg.query(text, params);
        return unwrap(name, res.fields, res.rows);
      } catch (e) {
        throw dbError(e.message, e.hint, 400);
      }
    }
  };
}

function dbError(message, hint, status) {
  const e = new Error(hint || message || 'Database error');
  e.code = message || 'error';
  e.hint = hint || null;
  e.status = status;
  return e;
}
