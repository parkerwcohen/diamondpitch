# Diamond Pitch

Predict every MLB at-bat (Strikeout · Walk · In-Play Out · Hit · Home Run) at player-specific odds.
**Free to play. Virtual points only. No real money, ever.**

**Status:** All planned phases done (Phase 9: architecture for future sports in `docs/PHASE9_ARCHITECTURE.md`). Not deployed yet: see `docs/DEPLOY.md`. History in `PROJECT_LOG.md` and `docs/`.

## What's here

```
apps/web          Next.js 16 PWA: Games, Live Game Center, Leaderboards, Leagues, Watch parties, Friends, Notifications (mobile-first)
apps/worker       Node worker: ingests a live or replayed game, runs the at-bat engine, nightly reconcile
packages/core     Sport-agnostic contract: SportModule, shared pricing rule, conformance check for new sports
packages/baseball Settlement mapping, at-bat state machine, grading + ledger math
packages/odds     Pricing (10 × 0.90 / p, clamped), odds model v1, backtest metrics
packages/providers MLB Stats API adapter, live poller, replay feed, Baseball Savant + weather parsers
supabase/         SQL migrations (schema, RLS, submit_prediction, profiles, stats), local config, email templates
docs/             Inspection, data-provider research, implementation plan, phase reports
docs/backtests/   Generated backtest reports + calibration charts (aggregate numbers only)
prototype/        The original static prototype (reference only)
```

## Run it locally

You need Node 22+ and Docker.

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start a local Supabase (database, auth, realtime) in Docker:
   ```bash
   npm run db:start
   ```
   The first start downloads images and takes a few minutes. It prints your local `ANON_KEY`.
3. Load the 30 MLB clubs (for favorite teams) and the league-average rates the placeholder odds use (fetches 2024–2025 totals from the MLB Stats API):
   ```bash
   npm run seed:teams
   npm run seed:league
   ```
4. Load play-by-play history for the player-specific odds (Baseball Savant, ~15 minutes the first time; cached after):
   ```bash
   npm run savant:download -- 2023 2024 2025
   npm run savant:verify -- 2023 2024 2025
   npm run savant:load -- 2023 2024 2025
   ```
   `savant:verify` checks every season against MLB's official totals (exact match). Without this step the app falls back to league-average odds and says so.
5. Mark the model as validated by running its backtest (writes the result to your local database):
   ```bash
   npm run backtest -- --season 2025 --model v1 --save
   ```
   Until a backtest passes, odds show as UNVALIDATED.
6. Configure the web app: copy `apps/web/.env.example` to `apps/web/.env.local` and paste the `ANON_KEY` and `SERVICE_ROLE_KEY` (server-only, used for account deletion).
7. Start the app and open http://localhost:3000 on your laptop or phone (same Wi-Fi: use your laptop's IP):
   ```bash
   npm run dev
   ```
8. Tap **Start replay** to play a real 2025 game as if it were live (10× speed is comfortable).

Accounts: everyone starts as a guest. **Profile → Save / sign in** attaches an email with a 6-digit code (no password), keeping all picks and points. Locally, the emails land in Mailpit at http://127.0.0.1:54324. Google and Apple sign-in are built but off: set them up in Supabase Auth, then set `NEXT_PUBLIC_AUTH_PROVIDERS=google,apple`.

You can also replay from the terminal:
```bash
npm run replay -- --game 776258 --speed 10
```
Options: `--from <atBatIndex>`, `--pregame <seconds>`, `--outage <atBatIndex>:<seconds>` (simulates a feed outage, so predictions pause).

Behind a corporate/cloud proxy, prefix Node commands with `NODE_USE_ENV_PROXY=1`.

## Run the worker in production mode

```bash
npm run worker -- serve      # follows every game starting within 45 min: feed, grading, push, admin voids, competitions
```

## Admin

```bash
npm run worker -- grant-admin --user <username> --role admin   # first admin (afterwards, admins grant roles in the app)
```
The console is at `/admin` (staff only): reports, chat moderation, username resets, suspensions, pausing games and
voiding at-bats. Every action is audit-logged. Details: `docs/SECURITY_REVIEW.md`.

## Load test (local only)

```bash
npm run loadtest -- --users 10000 --concurrency 250 --realtime 1000
```
Creates test fans in the local database, runs pick storms, settlements, leaderboard reads, live-update delivery and a
game ending, then checks the ledger. Refuses to run against anything but localhost.

## Nightly jobs

```bash
npm run worker -- reconcile            # check stats, leaderboards and points against the ledger
npm run worker -- reconcile --repair   # also rebuild mismatched stats/leaderboards (never touches the ledger)
npm run worker -- competitions         # freeze daily/weekly/season winners once their games are final
```
Exits with an error if anything disagrees, and writes each run to `audit_log`.

## Web push (optional, free)

```bash
npm run worker -- vapid-keys   # once: prints keys for the worker env and NEXT_PUBLIC_VAPID_PUBLIC_KEY
npm run worker -- push --watch # keep running next to the game worker: sends queued push notifications
```
Without keys the app works normally and says push isn't set up. Never commit the private key.

## Odds model and backtest

```bash
npm run weather:download -- 2023 2024 2025        # game-time weather (only the v1.1 challenger uses it)
npm run backtest -- --season 2024 --model v1 --tune  # tune on 2024 (never on the test season)
npm run backtest -- --season 2025 --model v1         # held-out test; writes docs/backtests/v1-2025.md
```
How the model works and the results: `docs/PHASE3_REPORT.md`.

## Tests

```bash
npm test             # unit tests (rules, pricing, feed parsing, replay)
npm run test:db      # database tests (needs `npm run db:start`)
npm run typecheck
npm run e2e          # Playwright at iPhone and Android sizes (starts the dev server)
```
If Playwright can't find its browser, install it with `npx playwright install chromium`, or point `PLAYWRIGHT_CHROMIUM_PATH` at an existing Chromium.

## Data and licensing

Development uses the free MLB Stats API and Baseball Savant, which are **not licensed for commercial use**. Downloaded feeds, play-by-play and weather are cached in `data/cache/` and are git-ignored on purpose: never commit them, since this repo is public. Read `docs/DATA_PROVIDERS.md` before any public launch.
