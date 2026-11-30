# The shop's database and scheduler

Postgres (Supabase in production), holding the records the website and staff screens need, and the scheduling rules. BridalLive stays the shop's point of sale. This database links to it record by record and keeps the two in step.

```
website pages ──> server API (server/) ──> database (this folder)
                       │                         │
                       └── sync worker ──────────┴──> BridalLive
                           pushes bookings, pulls counter bookings,
                           retries anything that fails
```

## What's in it

| Migration | Holds |
|---|---|
| `20261130000001_core.sql` | Customers, measurements, weddings and proms, looks, party members, styles, barcoded pieces, orders, rental holds by date, warehouse orders, payments, pickups, returns, condition history, staff notes |
| `20261130000002_integration.sql` | Links to BridalLive records, the outbox (work waiting to go out), sync history, messages, staff tasks |
| `20261130000003_scheduling.sql` | Opening hours, closed days, staff shifts and skills, rooms, kinds of visit, appointments, and the functions that find open times and book them |
| `20261130000004_lockdown.sql` | Only the server can run the functions |
| `20261130000005_sync_helpers.sql` | What the sync worker calls: link records, push a booking, import a BridalLive booking, fill in message text |
| `20261130000006_auth_ready.sql` | Ready for logins: account link on customers, single-use invite and log-in links, and (on Supabase only) the rules for who can see what |

`seed.sql` sets up the shop from the demo: hours, Thanksgiving, Christmas and New Year's Day, Marco, Jess and Lou with their shifts and skills, five rooms, seven kinds of visit, and the message wording. Check it against the real shop before going live.

## Rules the database enforces itself

These hold however a record is written: through the website, the staff screens, or a sync.

- **No double-booked person or room.** Two exclusion constraints on `appointments` refuse overlapping live bookings for one staff member or one room, even when two people book the same minute.
- **No double-booked jacket.** `rental_holds` refuses two live holds on one barcode whose dates overlap.
- **Open times follow every rule at once:** opening hours, closed days, the staff member's shift and skills, a free room of the right kind, notice periods, buffers after each visit, and longer visits for bigger groups.
- **Nothing gets lost when BridalLive is down.** A booking and its "send to BridalLive" job are written together. The worker retries with growing gaps between tries, and after 10 failures marks the job for a person to look at.
- **Counter bookings never vanish.** A BridalLive booking that clashes with one here is still brought in, without a staff member or room, and a "Double booking to sort out" task is raised.
- **Locked to the server.** Row-level security is on with no policies, and the public API roles can't run the functions. The browser never touches the database.

## Running it locally

```
cd db
npm install
npm test              # database rules: 22 tests
node test-api.mjs     # booking through the API, and the BridalLive sync: 15 tests
```

Against a real Postgres (Neon now, Supabase later), the server uses `DATABASE_URL`, and `node scripts/db-migrate.mjs --seed` loads it. [HOSTING.md](../HOSTING.md) covers costs and the move to Supabase.

`node scripts/serve.mjs` then runs the whole site with a real local Postgres (PGlite, saved in `db/.data/`, git-ignored) and the stand-in BridalLive. On the booking page (`/screens/Book.dc.html`), the days, the times and **Confirm & book** are all live.

To start the local database over, delete `db/.data/`.

## Going to Supabase

1. Create a Supabase project for the shop.
2. Run the migrations in order: in the SQL editor, or with `supabase db push`. Then run `seed.sql` once.
3. In Vercel's project settings, add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. This key is secret and server-only.
4. Add `CRON_SECRET` and a cron that calls `/api/sync/run` every 5 minutes. On the Hobby plan that has to be an outside scheduler, since Vercel's own crons run at most daily there.

## Scheduling and BridalLive

`SCHEDULE_MODE` picks where open times come from:

- **`local`** (default): this database's rules decide. Each booking is copied into BridalLive's calendar, under the right type, room and staff member, so it shows at the counter. BridalLive's calendar is pulled back every sync, so counter bookings block the same times here.
- **`bridallive`**: BridalLive's own scheduler gives the open times and takes the booking. This database keeps a linked copy for wedding-party tracking. Use it if the shop would rather set its hours and rooms in BridalLive.

Visit types, rooms and staff are matched to BridalLive's by name. Fix any that don't match in `server/bridallive-map.json` under `appointment_types`, `rooms` and `staff`.

**To confirm in BridalLive's test environment** (each is marked VERIFY in `server/bridallive.mjs`):
- the date format for open times
- the cancel call's body
- the calendar list's filter fields
- how start times are written
