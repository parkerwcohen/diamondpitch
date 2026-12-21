# Project Log — Diamond Pitch

## What it is
A mobile-first web app where fans predict the result of every MLB at-bat (Strikeout, Walk, In-Play Out, Hit, Home Run) at player-specific odds, for free virtual points. No real money, ever.

## Decisions
- 2026-12-21: Prototype (`prototype/`) is a UI/behaviour reference only; rebuilt on Next.js + Supabase + a Node worker.
- 2026-12-21: Develop on MLB Stats API / Baseball Savant / Retrosheet; license Sportradar or SportsDataIO before any public launch (`docs/DATA_PROVIDERS.md`).
- 2026-12-21 (approved): Force outs and fielder's choice with an out count as IN-PLAY OUT.
- 2026-12-21 (approved): Shown probabilities exclude VOID, so expected points per counted pick = 9.
- 2026-12-21 (approved): Long-running Node worker for ingestion (not Edge Functions); local Supabase in Docker for development instead of a cloud project for now.
- 2026-12-21: Picks go through a Postgres function with row locks (FOR SHARE vs the worker's FOR UPDATE), so picks and the lock never interleave.
- 2026-12-21: "Late" picks are judged by a dedicated `picked_at` column against the provider's first-pitch time (1 s grace); `locked_at` uses `clock_timestamp()` (found via the race test).
- 2026-12-21: Pitching change before lock = re-price for new picks, existing picks keep frozen odds. Pinch hitter before lock = existing picks voided (re-pick allowed); after lock = at-bat voids.
- 2026-12-21: Pitch-clock violations lock the at-bat; "Automatic Ball - Intentional" is the IBB lock signal.
- 2026-12-21: Scorer-ruling-pending holds settlement; a result that flips back gets a fresh revision key.
- 2026-12-21: Cached MLB feeds stay out of git (public repo). Tests use a hand-written fixture; real-game tests run only when the cache exists.

## Status
Phase 2 (core game + replay feed) done and tested: see `docs/PHASE2_REPORT.md`. All unit, database and Playwright tests pass.

## Next step
Phase 3: odds engine v1 (player splits, empirical-Bayes shrinkage, log5, park factors), snapshots per model version, `npm run backtest -- --season 2025 --model v1`, calibration report.
