# Phase 2 Report: Core Game

_2026-12-21_

## What was built

- **Rules (`packages/baseball`)**: settlement mapping for all 74 MLB event types (approved rule: force outs and fielder's-choice-with-out = In-Play Out; scorer-ruling-pending = hold), the at-bat state machine (UPCOMING → OPEN → LOCKED → SETTLED / VOIDED / CANCELLED, plus corrections), grading (won / lost / void / late) and append-only ledger math.
- **Odds (`packages/odds`)**: pricing `points = round(10 × clamp(0.90 / p, 1, 50))`, with probabilities renormalized without VOID, so each counted pick is worth about 9 points on average. The Phase 2 model is a placeholder: league-average odds from real 2024/2025 MLB totals, labelled **unvalidated**.
- **Database (`supabase/migrations`)**: games, at-bats, raw events, odds snapshots (immutable), predictions, settlements, point ledger (append-only), notifications, audit log, feed health, RLS on every table. Picks only go through `submit_prediction()`, which row-locks the at-bat, uses the database clock, rate-limits (20 per 10 s) and logs every rejection.
- **Providers (`packages/providers`)**: MLB Stats API adapter (normalized event model), live poller (de-dupes, surfaces scoring changes, marks the feed stale) and the **historical replay feed** (any finished game, 1×–60×, optional mid-game start and simulated outage).
- **Worker (`apps/worker`)**: one transaction per event, serialized per game, idempotent by key. Handles out-of-order events, pinch hitters, pitching changes, pitch-clock violations, intentional walks, suspensions/delays (pause), postponements/game end (cancel/void), feed outages (pause) and scoring corrections (reversal + adjustment, notification, audit).
- **Web (`apps/web`)**: Schedule (by date, live/upcoming/final, "Live" tab), Live Game Center (team-colour badges with no logos, score, inning, diamond with runners, count and outs, batter/pitcher card, the five tiles with probability, multiplier and points, lock status, pause banner, last result, recent plays, points ticker, "CALLED IT" toast). Anonymous sign-in for now. PWA manifest. Animations respect reduced-motion and never block input.

## Tests (all passing on 2026-12-21)

| Suite | Count | What it proves |
|---|---|---|
| Unit | 95 | Every event code (incl. the full official list), every state transition, pricing/EV ≈ 9, clamps, ledger math through chains of corrections, feed parsing, replay timing, live polling (dupes, outage → stale, correction and flip-back) |
| Database | 35 | Pick → change → lock → settle paid once; clear pick; void; pitch-clock and IBB locks; pitcher change keeps frozen odds; pinch hitter before/after lock; **late pick via feed lag graded LATE**; stale feed and suspension pause; final/postponed cancel; out-of-order; corrections (hit → error → hit) with notifications and audit; append-only enforcement; **11 forbidden writes by a normal user all blocked**; rate limit; **300 concurrent picks racing the lock** (no pick after lock is accepted); concurrent double settlement pays once; **full real game (77 PAs, 500 picks) reconciles exactly** |
| End-to-end (Playwright) | 6 | iPhone 14 and Pixel 7 sizes: schedule; full open → pick → lock → settle cycle with points matching; clearing a pick; tap targets ≥ 44 px |

The iPhone project runs in Chromium with iPhone screen and touch settings. Real Safari (WebKit) testing is part of Phase 8 mobile QA.

## Measured from real data

Pick window (end of last at-bat → first pitch, same half-inning, 4 games, 234 PAs): median **28 s**, 10% under **23 s**. Opening picks for the on-deck batter is worth considering in Phase 5–7.

## Not done yet / known gaps

- Odds are league-average for every batter (Phase 3 adds the real model and backtest).
- No real accounts, profiles or history screens (Phase 4); anonymous users only.
- Realtime uses row-change subscriptions plus a 5 s poll; switch to Broadcast channels before the Phase 8 load test.
- Post-game scoring changes after a game ends need a nightly "re-check recent finals" job (planned with the scheduler in Phase 4/8).
- No service worker / offline support yet; no Sentry yet (Phase 8).
- `next dev` tries to send telemetry; disable with `npx next telemetry disable` if you like.

## Accounts, costs, env vars

Nothing paid. Local Supabase runs in Docker. Env vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `DATABASE_URL` (see `apps/web/.env.example`).
