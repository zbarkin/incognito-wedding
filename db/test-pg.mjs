// Runs the stack the way Neon and Supabase will: migrations over a normal Postgres connection
// (the "pg" driver, DATABASE_URL), then booking and sync through the server's Postgres path.
// Then a Supabase dress rehearsal: the same migrations on a database that has Supabase's auth
// schema and roles, checking that the login rules switch on and keep people to their own data.
// Run: cd db && node test-pg.mjs
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { migrate } from './migrate.mjs';
import { apiFromEnv } from '../server/index.mjs';

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + String(e.stack || e).split('\n').slice(0, 3).join('\n       ')); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
function next(w, after = 3) { const d = new Date(); d.setDate(d.getDate() + after); while (d.getDay() !== w) d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
const sat = next(6);

async function serve(pg, port) {
  const server = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1' });
  await server.start();
  return server;
}

console.log('Postgres over the network (as with Neon)');
const pg1 = new PGlite({ extensions: { btree_gist } });
const s1 = await serve(pg1, 55432);
const URL1 = 'postgres://postgres:postgres@127.0.0.1:55432/postgres?sslmode=disable';

await test('the migration runner applies every file and the seed, then reports up to date', async () => {
  const logs = [];
  const n = await migrate(URL1, { seed: true, log: (m) => logs.push(m) });
  assert(n === 17, 'applied ' + n + ': ' + logs.join(' | '));
  assert(logs.includes('loaded seed.sql'));
  assert((await migrate(URL1, { log: () => {} })) === 0, 'not idempotent');
});

const api = await apiFromEnv({ ...process.env, DATABASE_URL: URL1, DATABASE_POOL_MAX: '1', CRON_SECRET: '' });
const call = async (method, path, body) => {
  const r = await api(new Request('http://localhost' + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, body: await r.json() };
};

await test('the server picks the Postgres connection when DATABASE_URL is set', async () => {
  assert(api.db.kind === 'postgres', api.db.kind);
});

await test('open days, open times and a booking work over the connection', async () => {
  const to = new Date(new Date(sat).getTime() + 13 * 864e5).toISOString().slice(0, 10);
  const days = await call('GET', `/api/schedule/days?kind=consult&from=${sat}&to=${to}`);
  assert(days.status === 200 && days.body.days.length >= 9 && /^\d{4}-\d{2}-\d{2}$/.test(days.body.days[0].date), JSON.stringify(days.body).slice(0, 200));
  const slots = await call('GET', `/api/schedule/slots?kind=fitting&date=${sat}`);
  const t = slots.body.slots.find((s) => s.time === '2:00 PM');
  assert(t, 'no 2 PM fitting');
  const b = await call('POST', '/api/schedule/book', { kind: 'fitting', starts_at: t.starts_at, customer: { first_name: 'Ravi', last_name: 'Patel', email: 'ravi@example.com' } });
  assert(b.status === 200 && b.body.booking.time === '2:00 PM', JSON.stringify(b.body));
});

await test('the sync runs over the connection', async () => {
  const r = await call('GET', '/api/sync/run');
  assert(r.status === 200 && r.body.ok && r.body.mapped.types === 7, JSON.stringify(r.body));
});

await test('login rules are skipped on plain Postgres (no Supabase auth here)', async () => {
  const r = await pg1.query(`select count(*)::int n from pg_policies where schemaname = 'public'`);
  assert(r.rows[0].n === 0, r.rows[0].n + ' policies');
});

await api.db.close();
await s1.stop();

console.log('Supabase dress rehearsal (auth schema and roles present)');
const pg2 = new PGlite({ extensions: { btree_gist } });
// What a Supabase database has before our migrations: roles, the auth schema, auth.users and auth.uid().
await pg2.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated, service_role;
  grant all on all tables in schema public to service_role;
  alter default privileges in schema public grant all on tables to service_role;
  alter default privileges in schema public grant all on sequences to service_role;`);
const s2 = await serve(pg2, 55433);
await test('migrations apply on a Supabase-shaped database, with the login rules switched on', async () => {
  await migrate('postgres://postgres:postgres@127.0.0.1:55433/postgres?sslmode=disable', { seed: true, log: () => {} });
  const r = await pg2.query(`select count(*)::int n from pg_policies where schemaname = 'public'`);
  assert(r.rows[0].n === 17, r.rows[0].n + ' policies');
});
await s2.stop();

// A wedding: Daniel (lead), Ravi (groomsman), and Kwame from another wedding.
await pg2.exec(`
  insert into auth.users values ('00000000-0000-0000-0000-00000000000d', 'daniel@example.com'),
                                ('00000000-0000-0000-0000-00000000000a', 'ravi@example.com'),
                                ('00000000-0000-0000-0000-00000000000b', 'kwame@example.com');
  insert into customers (first_name, last_name, email, auth_user_id) values
    ('Daniel', 'Okafor', 'daniel@example.com', '00000000-0000-0000-0000-00000000000d'),
    ('Ravi', 'Patel', 'ravi@example.com', '00000000-0000-0000-0000-00000000000a'),
    ('Kwame', 'Mensah', 'kwame@example.com', '00000000-0000-0000-0000-00000000000b');
  insert into events (event_kind, title, lead_customer_id) values ('wedding', 'Okafor & Whitman', 1), ('wedding', 'Mensah & Lee', 3);
  insert into party_members (event_id, customer_id, display_name, party_role, invite_code) values
    (1, 1, 'Daniel Okafor', 'Groom', 'code-daniel'), (1, 2, 'Ravi Patel', 'Groomsman', 'code-ravi'), (2, 3, 'Kwame Mensah', 'Groom', 'code-kwame');
  insert into measurements (customer_id, taken_where, measured_by, chest) values (1, 'in_store', 'staff', 41), (2, 'online', 'self', 40), (3, 'online', 'self', 44);`);
async function as(user, sql) {
  await pg2.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false);`);
  try { return (await pg2.query(sql)).rows; } finally { await pg2.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const RAVI = '00000000-0000-0000-0000-00000000000a', DANIEL = '00000000-0000-0000-0000-00000000000d';

await test('a groomsman sees his own measurements and nobody else\'s, not even the groom\'s', async () => {
  const m = await as(RAVI, 'select customer_id from measurements');
  assert(m.length === 1 && Number(m[0].customer_id) === 2, JSON.stringify(m));
});
await test('he sees his own wedding\'s party, not another wedding\'s', async () => {
  const p = await as(RAVI, 'select display_name from party_members order by id');
  assert(p.map((x) => x.display_name).join() === 'Daniel Okafor,Ravi Patel', JSON.stringify(p));
  const e = await as(RAVI, 'select title from events');
  assert(e.length === 1 && e[0].title === 'Okafor & Whitman');
});
await test('he can\'t read another member\'s private invite code', async () => {
  let blocked = false;
  try { await as(RAVI, 'select invite_code from party_members'); } catch (e) { blocked = /permission denied/.test(e.message); }
  assert(blocked, 'invite codes readable');
});
await test('only the lead can add someone to the party', async () => {
  let blocked = false;
  try { await as(RAVI, `insert into party_members (event_id, display_name, party_role) values (1, 'Gatecrasher', 'Groomsman')`); } catch (e) { blocked = /row-level security|permission denied/.test(e.message); }
  assert(blocked, 'a groomsman could add members');
  await as(DANIEL, `insert into party_members (event_id, display_name, party_role) values (1, 'James Hill', 'Best man')`);
  assert((await pg2.query(`select count(*)::int n from party_members where event_id = 1`)).rows[0].n === 3);
});
await test('logged out, only opening hours and visit types are visible', async () => {
  await pg2.exec('set role anon');
  try {
    assert((await pg2.query('select * from shop_hours')).rows.length === 6);
    let blocked = false;
    try { await pg2.query('select * from customers'); } catch (e) { blocked = /permission denied/.test(e.message); }
    assert(blocked, 'customers readable logged out');
  } finally { await pg2.exec('reset role'); }
});

console.log((failed ? 'FAILED ' : 'All passed: ') + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
