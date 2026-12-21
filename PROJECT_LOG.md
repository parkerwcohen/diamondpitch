# Project Log — Diamond Pitch

## What it is
A mobile-first web app where fans predict the result of every MLB at-bat (Strikeout, Walk, In-Play Out, Hit, Home Run) at player-specific odds, for free virtual points. No real money, ever.

## Decisions
- 2026-12-21: Prototype (`prototype/`) is a UI/behaviour reference only; rebuild fresh on Next.js + Supabase + a Node worker.
- 2026-12-21: Develop on MLB Stats API / Baseball Savant / Retrosheet; license Sportradar or SportsDataIO before any public launch (`docs/DATA_PROVIDERS.md`).
- 2026-12-21 (proposed): Long-running Node worker for live ingestion instead of Edge Functions (polling needs a process that stays up).
- 2026-12-21 (proposed): Picks go through a Postgres function with row locks, so a pick and the lock can never race.
- 2026-12-21 (proposed): Displayed probabilities exclude VOID, so expected points per counted pick = 9.

## Status
Phase 1 (inspect + plan + provider research) done. Waiting for approval of `docs/IMPLEMENTATION_PLAN.md` and answers to open questions.

## Open questions
1. Force outs / fielder's choice where an out is made: IN-PLAY OUT (recommended) or VOID?
2. Supabase: new free project `diamond-pitch` (recommended) or reuse the paused `boxscore` project?

## Next step
Phase 2: monorepo scaffold, database migrations, replay feed, at-bat state machine, settlement, Live Game Center.
