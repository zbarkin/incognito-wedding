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

## Switching on Order status (customer sign-in)

The Order status page (`designs/OrderStatus.dc.html`) and its server side (`server/account-api.mjs`, migration `20261208000018_account.sql`) are built and tested against the local database. Sign-in itself is Supabase Auth, which needs a Supabase project of the shop's own. Until that exists the page says sign-in isn't switched on and shows a sample.

Nothing below has been run against a real Supabase project yet. Treat the first sign-in as a test.

**1. Create the project** (you, in Supabase): a new organization for Incognito, one project. Free is fine for testing; Pro ($25 a month) before real customers, because free projects pause when idle. See [HOSTING.md](../HOSTING.md).

**2. Load the database:** `DATABASE_URL=<the project's connection string> node scripts/db-migrate.mjs --seed`. Migration 6 switches on the who-sees-what rules; migration 18 adds the account functions, shipping addresses and shipping fields on orders.

**3. Tell the server where it is.** In the host's environment settings (Vercel now, Cloudflare later):

| Name | Value | Secret? |
|---|---|---|
| `DATABASE_URL` | the pooled connection string | yes |
| `SUPABASE_URL` | `https://<project>.supabase.co` | no |
| `SUPABASE_ANON_KEY` | the publishable (anon) key | no, it is made to be public |
| `AUTH_METHODS` | which buttons to show: `email`, then add `google`, `apple`, `sms` as each is set up | no |

Never put the service-role key in `SUPABASE_ANON_KEY`. The page receives that value.

**4. Email codes** (works first, costs nothing): in Supabase, Authentication → Emails, edit the "Magic Link" template so it shows the code, `{{ .Token }}`, and not only a link. Supabase's built-in email is for testing and is tightly rate-limited; for real use connect Resend under Authentication → SMTP.

**5. Where sign-in may return to:** Authentication → URL Configuration. Set the Site URL to the live site, and add the Order status page's full address (and the test site's) to the redirect list. Google and Apple send people back there.

**6. Google:** create an OAuth client in Google Cloud (type: Web application), with Supabase's callback address `https://<project>.supabase.co/auth/v1/callback` as an authorized redirect. Paste the client ID and secret into Authentication → Providers → Google. Free. Then add `google` to `AUTH_METHODS`.

**7. Apple:** needs an Apple Developer membership ($99 a year). Create a Services ID with the same Supabase callback address, and a Sign in with Apple key; paste them into Authentication → Providers → Apple. Apple's secret expires every six months and has to be made again. Then add `apple` to `AUTH_METHODS`.

**8. Text codes:** Authentication → Providers → Phone, with Twilio. This needs the carrier registration described in HOSTING.md and costs about a cent a code. Leave it until texts are set up; email covers everyone meanwhile. Then add `sms` to `AUTH_METHODS`.

**How an account finds its orders.** On first sign-in the server ties the account to the customer record with the same verified email (or a mobile number only one customer has). That is the same record the wedding party, the measurement form and bookings use, so a groomsman who joined with his email sees his party, his own pieces and his own balance. An email the shop has never seen gets an empty account.

**Still to build:**
- Online-shop orders live in BridalLive, not in the `orders` table, so they don't show under Order status yet. They need to be copied in at checkout or by the sync.
- "Pay now" opens the customer's BridalLive Client Portal page. Whether that page takes the payment is one of the VERIFY items in `server/bridallive.mjs`.
- Party status, Join your party and the measurement form still work by invite code and this phone's memory. They link to and from Order status, but don't yet read the signed-in account.
- Staff have no screen yet for setting an order to "ship", with a carrier and tracking number.
