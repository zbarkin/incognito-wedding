// The server's way into the database. One call, db.rpc(name, args), runs a database function
// with named arguments, so the rest of the server doesn't care which database it is:
//
//   Supabase  when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set: functions are called
//             through Supabase's REST API with the service key (server only, never the browser).
//   local     otherwise, when the local tooling is installed (cd db && npm install): a real
//             Postgres inside Node, saved in db/.data, with the same migrations.
//
// Database errors come back as Error with .code (the message the function raised, e.g.
// 'slot_taken') and .hint (a sentence for the customer).
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export async function openDb(env = process.env) {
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

function supabaseDb(url, key) {
  const base = url.replace(/\/$/, '') + '/rest/v1/rpc/';
  return {
    kind: 'supabase',
    async rpc(name, args = {}) {
      const r = await fetch(base + name, {
        method: 'POST',
        headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' },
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
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('bad function name');
      const keys = Object.keys(args);
      for (const k of keys) if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error('bad argument name');
      const params = keys.map((k) => { const v = args[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
      const call = name + '(' + keys.map((k, i) => k + ' => $' + (i + 1)).join(', ') + ')';
      try {
        const res = await pg.query('select * from ' + call, params);
        // A function returning one value comes back as one row with one column named after it.
        if (res.fields.length === 1 && res.fields[0].name === name) return res.rows.length ? res.rows[0][name] : null;
        return res.rows;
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
