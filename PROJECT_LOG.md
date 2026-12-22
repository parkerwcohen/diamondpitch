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
- 2026-12-22: Odds history comes from Baseball Savant play-by-play (2023–2025), filtered server-side to PA-ending pitches; each season is checked against MLB's official totals (exact match). `truncated_pa` settles as VOID.
- 2026-12-22: Model v1 = platoon splits + two-level empirical-Bayes shrinkage + odds-ratio + park + base/out state. Tuned on 2024 only; 2025 is the held-out test.
- 2026-12-22: Pass criteria fixed in code before testing (beat baseline on log loss and Brier, calibration ≤ 0.5 pt and ECE ≤ 1% per outcome, 9 ± 0.5 points per pick). v1 passed and is labelled BACKTESTED.
- 2026-12-22: v1.1 (weather + Statcast contact) not adopted: better log loss but failed the HR points check; not re-tuned on the test season.
- 2026-12-22: Replays keep their original date in `games.stats_as_of` so odds only use history from before the real game.

## Status
Phase 3 (odds engine v1 + backtest) done and tested: see `docs/PHASE3_REPORT.md` and `docs/backtests/v1-2025.md`. 157 unit/database tests and 8 Playwright tests pass.

## Next step
Phase 4: accounts and points (email/Google/Apple sign-in, profiles, pick history, accuracy, streaks, ledger reconciliation job).
