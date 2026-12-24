# Security review (Phase 8, 2026-12-24)

What was checked, what was wrong, what was fixed, and what is still open. The checks marked **(test)** run on
every `npm run test:db`, so a future change that breaks them fails the build.

## The rules this app must keep

- Fans can never write points, settlements, results, odds or locked picks. Only the worker (service role) can.
- Every pick goes through one checked server function (`submit_prediction`): state, lock time, rate limit.
- Points come only from the ledger (`point_transactions`), and every total can be rebuilt from it.
- The phone never calculates odds or grades picks.
- All times come from the server or the data feed, never the phone's clock.

## How it was checked

1. **Every table has row-level security** (test). No exceptions.
2. **Fans have no write grants on any table** (test): no INSERT, UPDATE, DELETE or TRUNCATE for `anon` or
   `authenticated`. Every write is a checked function that returns `{ok, reason}`.
3. **Every privileged (security definer) function pins `search_path`** (test), so it can't be tricked into
   running someone else's function.
4. **Function allow-list** (test): signed-out visitors can call exactly one function (`get_share_card`).
   Signed-in fans can call a fixed list of 69; internal helpers (grading, ledger, notifications, admin
   logging, rank refresh, the retention queue) are on a forbidden list the test checks.
5. **Other fans' private profile fields are unreadable** (test).
6. **Rate limits** on picks, chat, friend requests, reports, blocks, analytics (test for analytics).
7. **Ledger reconciliation**: after an admin void of an already-graded at-bat, `reconcile` finds no
   mismatches (test), and the 10,000-fan load test checks awarded points = ledger = leaderboard.
8. **Browser hardening** (e2e test): Content-Security-Policy, no framing, no MIME sniffing, strict referrer,
   HSTS, camera/mic/location off. The test also fails on any CSP violation in the console.

## Found and fixed in this phase

| Problem | Risk | Fix |
|---|---|---|
| Any signed-in fan could read every profile row (incl. settings) | Privacy leak | Profiles readable only by their owner; others see public fields through checked functions |
| Trigger functions (new-user setup, notification filters, push queue, first-pick badge) were callable directly | Fans could fire internal logic | Execute revoked from everyone |
| Analytics and block had no rate limit | Database load / abuse | 30 per minute and 30 per hour |
| New admin tables got Supabase's default write grants | Fans could write admin commands | All grants revoked; test now catches this for any future table |
| Live updates used table change feeds | Each change was checked against every viewer: would not hold at 10,000 | Private Broadcast channels with a database policy: game channels for signed-in fans, `user:<id>` only for that fan, party channels only for members |

## Admin tools and their limits

- Roles live in `admins` (admin or moderator). Only an admin can grant roles, never to themselves. The first
  admin is granted from the server (`npm run worker -- grant-admin --user <username> --role admin`).
- Moderators: review reports, delete chat messages, reset offensive usernames, suspend fans.
- Admins only: pause/resume a game, void an at-bat, change roles.
- **Voiding an at-bat** is a request: the admin page queues it, and the worker carries it out under the same
  game lock as the live feed, so points are reversed through the ledger exactly like a scoring correction.
  Later feed updates for that at-bat are ignored. Every fan who picked gets a notification.
- **Suspension** bans the account in Supabase Auth (it can't sign in or refresh), from a server route that
  first checks the caller's role.
- Every admin action is written to `audit_log` with who did it and why.

## Still open (before a public launch)

- **Data licensing** blocks a commercial launch: see `docs/DATA_PROVIDERS.md`.
- **CSP allows inline scripts** (Next.js needs them without per-request nonces). Low risk today (no
  user HTML is ever rendered), but nonces are the better long-term fix.
- **No CAPTCHA on guest sign-up.** Supabase's per-IP limit applies; add Turnstile or hCaptcha if bots show up.
- **Email notifications** and **Apple sign-in** are off (they need paid accounts).
- **Supabase dashboard access**: turn on 2FA for every person with access to the production project, and keep
  the service role key only in Vercel and the worker host.
- An outside penetration test is worth doing before any large launch; this review was done by the builder.
