# Hosting, costs, and the move to Supabase

Prices checked November 30, 2026. Check each provider's page before signing up, because prices change.

## Now: about $10 a month

| Piece | Choice | Monthly |
|---|---|---|
| Database | **Neon Free**: Postgres, 1 GB, 100 compute-hours a month. Sleeps when idle and wakes on its own in under a second. | $0 |
| Website and server | **Cloudflare Workers** (free: 100,000 requests a day; Workers Paid: $5) | $0–5 |
| Email (confirmations, invite links) | **Resend Free** (3,000 a month, at most 100 a day) | $0 |
| Texts | **Twilio**: phone number about $1.15 a month, plus about $0.0083 a text plus carrier fees, plus the US carrier registration below | see below |

**Vercel's free (Hobby) plan isn't allowed for a business site.** Vercel limits Hobby to personal, non-commercial use. Its Pro plan is $20 a month, which is over budget on its own. The test site on Vercel is fine for showing your father, but the live site should move:

- **Cloudflare Workers** (recommended): the server already has a Worker entry (`server/worker.mjs`).
- **Or Vercel Pro**, if the budget allows.

**Texts are where the cost is.** US carriers require every business texting through an app to register first (this is called A2P 10DLC):

| Registration type | One-time | Monthly |
|---|---|---|
| Standard brand | $46, plus $15 to vet the campaign | $10 for the campaign |
| Sole-proprietor brand | $4.50 | $2, with a lower sending limit |

On top of registration, each text costs about one cent. At about 1,000 weddings a year, with a handful of texts per groomsman, that's roughly $5–15 a month. **The $10 covers the database, hosting and email, but not texts with standard registration.** Either bill texts to Incognito at cost on top of the $10, or start with email for links and confirmations and add texts later. The code already sends texts and emails through whichever is set up.

## Later: Supabase, for logins

**Logins for wedding parties.** Supabase Auth counts monthly active users: the people who log in at least once in a month.

| Who | People a year | Logging in during a busy month |
|---|---|---|
| ~1,000 weddings × ~8 people | ~8,000 | maybe 1,500–2,500 |
| Proms | a few hundred | a few hundred |
| Supabase's allowance | | **50,000** free, **100,000** on Pro, then $0.00325 each |

**Logins themselves cost nothing extra at this size**, even at 10 times the volume. The real cost is the Supabase plan:

| | Monthly |
|---|---|
| Supabase Pro, which is needed for a live site (free projects pause after a week idle and have no backups) | $25 |
| Covered by the compute credit included with Pro, if Incognito has its own Supabase organization with one project | $0 extra |
| Hosting | $0–5 |
| Texts | ~$5–15 |
| **Total** | **about $35–45** |

Put it in a Supabase organization of Incognito's own, so it's billed to them and isn't counted against your personal free projects.

**Online orders (about 10,000 a year) through Shopify:** Shopify runs customer accounts and checkout itself, at no cost to Supabase. If orders went through our own site with accounts instead, that's still only about 1,000 people logging in a month, well inside the free allowance.

**Login method:** no passwords.
- A groomsman's invite link logs him in.
- After that, he gets a link by email or a code by text. Text codes go through Twilio and cost about a cent each.
- Supabase Auth supports both.
- Until the move, the invite links in `access_links` do the same job.

## Moving from Neon to Supabase

The database is plain Postgres, written so the move is a copy, not a rewrite:

1. **Create the Supabase project** in Incognito's organization.
2. **Load the structure:**
   ```
   DATABASE_URL=<Supabase direct connection> node scripts/db-migrate.mjs
   ```
   The same migrations run there. Migration 6 sees Supabase Auth and switches on the login rules: who can see which wedding, and that nobody sees anyone else's measurements.
3. **Copy the data:**
   ```
   pg_dump --data-only --exclude-table=_migrations <Neon URL> | psql <Supabase URL>
   ```
4. **Point the server at Supabase:** change `DATABASE_URL` to Supabase's pooled (Supavisor) connection string. The server code doesn't change.
5. **Turn on Supabase Auth** for the party pages. On someone's first login, their account is linked to their existing customer record by email (`customers.auth_user_id`).

## What's tested

`npm test` runs 55 tests:
- the database rules
- double booking: a double click makes one booking, one person or one wedding-party member can't be in two visits at once, and a BridalLive counter booking with no staff member still blocks someone's time (or is flagged if everyone is busy)
- booking and the BridalLive sync, end to end
- the same over a real Postgres connection, the way Neon and Supabase are used
- a Supabase rehearsal: the migrations on a database with Supabase's auth set up, checking that a groomsman sees only his own measurements and his own wedding, can't read others' invite links, and can't add people to the party

Sources:
- [Neon pricing](https://neon.com/pricing)
- [Neon Free plan limits](https://neon.com/faqs/free-plan-limits-and-quotas)
- [Supabase pricing](https://supabase.com/pricing)
- [Supabase monthly active users billing](https://supabase.com/docs/guides/platform/manage-your-usage/monthly-active-users)
- [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Twilio US SMS pricing](https://www.twilio.com/en-us/sms/pricing/us)
- [Twilio A2P 10DLC fees](https://support.twilio.com/hc/en-us/articles/1260803965530)
- [Resend pricing](https://resend.com/pricing)
- [Amazon SES pricing](https://aws.amazon.com/ses/pricing/)
