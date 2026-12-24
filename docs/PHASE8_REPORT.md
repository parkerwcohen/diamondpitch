# Phase 8 report: production readiness

Built: admin and moderation tools, a security review with automated checks, a 10,000-fan load test (and the
fixes it forced), and a deploy guide. **Nothing is deployed.**

## What was built

**Admin console** (`/admin`, staff only, hidden from search engines)
- Overview: open reports, live games, feed health, recent admin actions.
- Reports: review, action or dismiss with a note; delete chat messages; reset an offensive username (the fan
  gets a notification); suspend for N hours (bans sign-in through Supabase Auth) or lift it.
- Games (admin only): pause/resume picks on a game; void an at-bat with a reason. A void is queued and carried
  out by the worker under the game lock, so points reverse through the ledger exactly like an official
  scoring change. Later feed updates for that at-bat are ignored.
- Roles: admin or moderator; only admins grant roles, never to themselves. First admin is granted from the
  server with `npm run worker -- grant-admin`.
- Every action is audit-logged with who and why.

**Production worker:** `npm run worker -- serve` follows every game starting in the next 45 minutes, retries a
failing feed, sends push, carries out admin voids, processes badges and challenges, and freezes competitions
every 15 minutes.

**Security:** see `docs/SECURITY_REVIEW.md`. Found and fixed: profiles readable by every signed-in fan,
internal trigger functions callable by fans, missing rate limits on analytics and blocking, and default write
grants on new tables. Added browser security headers (CSP, no framing, HSTS and more). Tests now fail on any
table without RLS, any fan write grant, or an unexpected callable function.

## Load test: 10,000 fans (local, 4 CPUs shared by the database, the API, realtime and the test itself)

`npm run loadtest -- --users 10000 --concurrency 250 --realtime 1000`, full output kept out of the repo.

| What | Before fixes | After fixes |
|---|---|---|
| Settle one at-bat with 10,000 picks (game blocked) | 26.6 s | **1.7 s** |
| Badges and challenges for 10,000 fans | inside the 26.6 s | ~24 s in the background (game not blocked) |
| Global leaderboard ranks ready after a settlement | ranked on every view | **0.7 s** |
| 20,000 leaderboard + summary reads | 208 s, 433 errors/timeouts | 145 s, **0 errors** |
| End a game (recaps, awards, notifications) | 45 s at only 2,000 fans | **2.1 s at 10,000** |
| Live update to phones | 0 delivered (change feeds) | **all 458 connected phones, p95 89 ms** |
| Ledger: points awarded = ledger = leaderboard | matched | **matched (174,000 = 174,000 = 174,000)** |

Pick storms: all 20,000 picks accepted, none lost; about 180–200 picks per second with a median of 1.2–1.4 s.
The bottleneck there was the local API server's CPU (verifying the signed session token on each request),
not the database (each pick takes ~6 ms inside Postgres). On Supabase this layer runs on the project's own
compute, so it scales with the plan.

**What this does not prove.** A laptop-sized local stack can't show real cloud numbers. It shows that the
database work stays small per fan, nothing is quadratic any more, and points never drift. Only 458 of
1,000 test phones connected in 30 seconds, because of the local realtime server's join rate. Supabase's real
realtime limits are lower than 10,000 viewers on the Pro plan (see `docs/DEPLOY.md`), so a game with more
than ~2,000 live viewers needs a bigger plan or a cached live-state endpoint. Measure on the real project
before a big launch.

## What was fixed because of the load test

- **Settlement** writes all picks in two bulk statements instead of one per pick.
- **Badges and challenges** moved to a queue the worker drains right after each settlement commits.
- **Global leaderboards** store ranks (refreshed at most every 3 s), falling back to live ranking if they're
  ever more than 30 s stale.
- **Game recaps**: the friends list and awards were each checked fan-by-fan against every other fan; now
  single joins.
- **Live updates** use private Broadcast channels instead of table change feeds, and only send what a
  viewer actually sees (the worker's per-event heartbeat no longer goes to every phone). Phones spread their
  reloads over ~1 s, and refresh once after a dropped connection comes back.
- **Monthly/daily competitions** query: 41 s → 3.5 s in tests.

## Tests

- Unit + database: 238 / 238 (`npm run test:all`), including 12 new admin/security tests.
- Typecheck clean; production build passes.
- Browser (Playwright, iPhone + Android sizes): 42 / 42, including the new admin flow, the security header
  test, and live updates over the new Broadcast channels.
- Rebuilt the database from the migration files alone (as production will be), re-seeded, and re-ran:
  238 / 238, plus the party/admin browser tests and a small load test (ledger matches, 100/100 phones got
  the live update within 40 ms).

## What's left

- Deploy (needs go-ahead, accounts and a little money): `docs/DEPLOY.md`.
- Licensed data before any commercial launch.
- Phase 9: architecture for future sports.

## Accounts, costs and keys needed to go live

- **Supabase** production project: free to start; Pro is $25/month plus compute for real traffic.
- **Vercel**: free Hobby for a non-commercial beta; Pro $20/month if commercial.
- **Worker host** (Render, Fly.io or Railway): about $6–7/month for a small always-on machine.
- **Email sender (SMTP)** for sign-in codes at scale: Supabase's built-in sender is for testing only.
- Env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (secret),
  `NEXT_PUBLIC_SITE_URL`, `DATABASE_URL` (secret), optional `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (secret) /
  `VAPID_SUBJECT` / `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
- Still paid and off: Apple sign-in ($99/year developer program).
