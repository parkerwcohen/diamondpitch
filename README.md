# Diamond Pitch

Predict every MLB at-bat (Strikeout · Walk · In-Play Out · Hit · Home Run) at player-specific odds.
**Free to play. Virtual points only. No real money, ever.**

**Status:** Phase 2 (core game + replay feed) done. See `PROJECT_LOG.md` and `docs/`.

## What's here

```
apps/web          Next.js 16 PWA: Schedule + Live Game Center (mobile-first)
apps/worker       Node worker: ingests a live or replayed game, runs the at-bat engine
packages/core     Sport-agnostic interfaces (for future NFL/NBA modes)
packages/baseball Settlement mapping, at-bat state machine, grading + ledger math
packages/odds     Pricing (10 × 0.90 / p, clamped) + placeholder league-average model
packages/providers MLB Stats API adapter, live poller, historical replay feed
supabase/         SQL migrations (schema, RLS, submit_prediction), local config
docs/             Inspection, data-provider research, implementation plan, phase reports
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
3. Load the league-average rates the placeholder odds use (fetches 2024–2025 totals from the MLB Stats API):
   ```bash
   npm run seed:league
   ```
4. Configure the web app: copy `apps/web/.env.example` to `apps/web/.env.local` and paste the `ANON_KEY`.
5. Start the app and open http://localhost:3000 on your laptop or phone (same Wi-Fi: use your laptop's IP):
   ```bash
   npm run dev
   ```
6. Tap **Start replay** to play a real 2025 game as if it were live (10× speed is comfortable).

You can also replay from the terminal:
```bash
npm run replay -- --game 776258 --speed 10
```
Options: `--from <atBatIndex>`, `--pregame <seconds>`, `--outage <atBatIndex>:<seconds>` (simulates a feed outage, so predictions pause).

Behind a corporate/cloud proxy, prefix Node commands with `NODE_USE_ENV_PROXY=1`.

## Tests

```bash
npm test             # unit tests (rules, pricing, feed parsing, replay)
npm run test:db      # database tests (needs `npm run db:start`)
npm run typecheck
npm run e2e          # Playwright at iPhone and Android sizes (starts the dev server)
```
If Playwright can't find its browser, install it with `npx playwright install chromium`, or point `PLAYWRIGHT_CHROMIUM_PATH` at an existing Chromium.

## Data and licensing

Development uses the free MLB Stats API, which is **not licensed for commercial use**. Downloaded game feeds are cached in `data/cache/` and are git-ignored on purpose: never commit them, since this repo is public. Read `docs/DATA_PROVIDERS.md` before any public launch.
