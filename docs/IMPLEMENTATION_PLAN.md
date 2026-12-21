# Diamond Pitch — Implementation Plan

_Status: APPROVED 2026-12-21. Phase 1 done · Phase 2 done (see PHASE2_REPORT.md)_

## 1. Architecture

```
            ┌──────────────── Vercel ────────────────┐
 Phone ───▶ │ apps/web  Next.js App Router PWA       │──── reads (RLS) ────┐
 (PWA)      │  • Server Actions / Route Handlers     │                     │
            │  • calls submit_prediction() RPC       │──── RPC ───────────▶│
            └────────────────────────────────────────┘                     │
                    ▲  Supabase Realtime (Broadcast per game)              ▼
                    │                                   ┌──────── Supabase ────────┐
            ┌───────┴──────── Worker (Node) ────────┐   │ Postgres + RLS           │
 Provider ─▶│ apps/worker                           │──▶│ Auth (email/Google/Apple)│
 (MLB API / │  adapter → ingest → state machine →   │   │ Realtime, Storage        │
  replay)   │  odds engine → lock → settle → ledger │   │ pg_cron (nightly jobs)   │
            └───────────────────────────────────────┘   └──────────────────────────┘
```

**Monorepo (npm workspaces):**

```
apps/web          Next.js + Tailwind (UI only; never computes odds or settles)
apps/worker       long-running Node/TypeScript ingestion + game engine
packages/core     sport-agnostic interfaces: Sport, Game, Event, PredictionMarket, Settlement
packages/baseball MLB rules: event-code mapping, at-bat state machine, settlement
packages/odds     odds engine v1 (pure functions) + pricing
packages/providers adapters: mlb-statsapi, replay, (later) sportradar
packages/db       generated Supabase types, typed queries, Zod schemas
supabase/         SQL migrations, RLS policies, seed, pgTAP tests
scripts/          backtest CLI, data import (Savant / Retrosheet)
```

The game logic sits in plain TypeScript packages with no web or database code inside. That means it is fast to unit-test, and the same code runs in the worker, the backtest CLI and the replay feed.

### Worker: Node service, not Edge Functions (recommendation)

Live baseball needs a poll every 2–5 seconds per game for 3+ hours, plus memory of what each game looked like a moment ago (for de-duplicating and ordering events). Supabase Edge Functions are short-lived (wall-clock limits of minutes) and pg_cron's finest schedule is about once a minute. Edge Functions are great for request/response jobs, but a poller in them would be a fragile chain of restarts.

So: **one small always-on Node worker.**
- Dev/offseason: runs on your laptop or in this cloud session (`npm run worker -- --replay 2025-10-01:NYY@TOR --speed 30`).
- Production: Fly.io or Railway, about $5/month for one small machine. **I'll ask before creating anything paid.**
- One worker leader per game (advisory lock in Postgres) so two workers can't double-process.

Edge Functions are still used for: share-card images (or Vercel OG), push notifications, admin re-grade jobs.

### Server-authoritative picks (the key design)

Picks go through a Postgres function `submit_prediction(at_bat_id, outcome)` (security definer, called via RPC):
1. Rate-limit check.
2. `SELECT … FROM at_bats WHERE id = $1 FOR SHARE` → must be `OPEN` and not paused.
3. Upsert the user's row, stamped with `now()` (database clock).

The worker locks an at-bat with `UPDATE at_bats SET state='LOCKED' … ` which needs a row lock that conflicts with `FOR SHARE`. So a pick and a lock can't interleave: every pick lands either fully before the lock or is rejected after it. Rejected attempts go to `prediction_rejections`.

**Feed-latency guard:** the feed itself lags live action. A fan in the stadium could see pitch 1 leave the park before our feed knows. So on settlement we also compare each pick's `updated_at` with the provider's first-pitch timestamp (minus a measured clock-skew margin). Picks made after the real first pitch are marked `LATE` → void, logged. This is the "provider timestamp + server time" rule.

## 2. Data model (Postgres)

All tables: `id uuid pk`, `created_at`, `updated_at`, RLS on. Key columns only:

**Reference:** `teams` (abbr, name, colors, provider_ids jsonb) · `players` (name, bats, throws, provider_ids) · `player_season_stats` / `pitcher_season_stats` (season, split vs L/R, PA, K, BB, 1B, 2B, 3B, HR, HBP, SF, SH, ROE, Statcast cols) · `league_season_rates` · `park_factors` (season, venue, factor per outcome) · `venues`.

**Games:** `games` (provider, provider_game_id UNIQUE, date, home/away, venue, status, inning, half, outs, balls, strikes, runners jsonb, score, last_event_at, feed_state: ok/stale/paused, paused_reason) · `game_events` (game_id, idempotency_key UNIQUE = provider_game_id:at_bat_index:play_event_index, provider_ts, received_at, raw jsonb, normalized jsonb) · `at_bats` (game_id, index, batter_id, pitcher_id, state, opened_at, locked_at, lock_provider_ts, result_code, outcome, settled_at, version, UNIQUE(game_id, index)).

**Odds:** `model_versions` (name, params jsonb, validated bool, backtest_report jsonb) · `odds_config_versions` (reward_factor, base_reward, min/max multiplier, active_from) · `odds_snapshots` (at_bat_id, model_version_id, config_version_id, probs jsonb {K,BB,OUT,H,HR,VOID}, multipliers, points, inputs_hash, inputs jsonb).

**Predictions & money-free points:** `predictions` (user_id, at_bat_id, outcome, snapshot_id, status: open/locked/won/lost/void/late, UNIQUE(user_id, at_bat_id)) · `prediction_rejections` · `settlements` (at_bat_id, version, outcome, reason, settled_by) · `point_transactions` (append-only: user_id, prediction_id, settlement_id, kind award/reversal/adjustment, points, UNIQUE(prediction_id, settlement_id, kind)). Totals are always `SUM(point_transactions)`.

**Social & competition (Phases 4–7):** `profiles`, `leaderboard_entries` (scope, scope_id, period, period_key, points, picks, correct, streak, rank, prev_rank), `friendships`, `friend_requests`, `blocks`, `leagues`, `league_members`, `league_invites`, `competitions`, `competition_entries`, `watch_parties`, `watch_party_members`, `messages`, `reactions`, `challenges`, `challenge_progress`, `achievements`, `user_achievements`, `notifications`, `notification_preferences`, `reports`.

**Ops:** `admin_users`, `admin_logs`, `feed_health` (game_id, last_poll_at, lag_ms, errors, duplicates), `audit_log`.

**RLS rules in one line each:** users read public reference data; read own predictions, and others' only after lock; insert/update predictions only via `submit_prediction`; never write points, settlements, odds, results or at-bat state (service role only); admin tables admin-only.

## 3. Game rules — settlement mapping (draft)

MLB Stats API `result.eventType` → outcome. Every row gets a unit test. **Verified against the live `/api/v1/eventTypes` list on 2026-12-21** (74 codes).

| Outcome | eventType codes |
|---|---|
| STRIKEOUT | `strikeout`, `strike_out` (alias), `strikeout_double_play`, `strikeout_triple_play` (includes dropped third strike where batter reaches) |
| WALK | `walk`, `intent_walk` |
| HIT | `single`, `double`, `triple` |
| HOME RUN | `home_run` (incl. inside-the-park) |
| IN-PLAY OUT | `field_out` (ground/fly/line/pop), `grounded_into_double_play`, `double_play`, `triple_play`, `grounded_into_triple_play` |
| IN-PLAY OUT (approved) | `force_out`, `fielders_choice_out` |
| **HOLD** (don't settle yet) | `os_ruling_pending_primary`, `os_ruling_pending_prior`: official scorer hasn't ruled; settle when the final code arrives |
| VOID | `hit_by_pitch`, `field_error`, `fielders_choice` (no out), `catcher_interf`, `batter_interference`, `fan_interference`, `sac_fly`, `sac_fly_double_play`, `sac_bunt`, `sac_bunt_double_play`; PA cut short by `caught_stealing_*`, `pickoff_*`, `pickoff_caught_stealing_*`, `cs_double_play`, `runner_double_play`, `other_out`, `runner_interference`; anything unknown (logged as a data-quality flag) |
| Not a PA result (ignored for settlement) | `pitcher_step_off`, `mound_visit`, `batter_timeout`, `no_pitch`, `forced_balk`, `balk`, `wild_pitch`, `passed_ball`, `stolen_base*`, `defensive_indiff`, `runner_placed`, substitutions, `injury`, `ejection`, `game_advisory`, `at_bat_start`, `error`, `pickoff_error_*`, `other_advance`, `fielder_interference`, `batter_turn`, `umpire_substitution`, `pitcher_switch` |

Edge cases: pinch hitter mid-PA → void · automatic extra-inning runner is not a PA (no at-bat opened) · pitch-clock violation counts as "first pitch" for locking (it changes the count) · suspended game → at-bats stay LOCKED until resumption, then settle; postponed before the PA starts → CANCELLED · post-game scoring change → new settlement version, reversal + new award rows, notification, audit entry.

**Pricing note:** the five shown probabilities are re-normalized to exclude VOID, so that the expected value per *counted* pick is 0.90 × 10 = 9 points. Rounding and the multiplier clamp nudge this slightly; the backtest measures it.

## 4. Odds engine v1 (Phase 3)

1. Per-PA rates for 6 outcomes (K, BB, OUT, 1B/2B/3B→H, HR, VOID-ish events) for batter vs pitcher hand and pitcher vs batter hand, season + prior seasons weighted.
2. Empirical-Bayes shrinkage: `rate = (events + k·league) / (PA + k)` with k per outcome taken from published stabilization points (e.g. K% stabilizes fast, HR and hits slowly). k gets tuned in the backtest.
3. Combine with the odds-ratio (log5) method per outcome: `odds = odds_bat × odds_pit / odds_lg`, then normalize.
4. Multiply by park factor per outcome; weather and Statcast adjustments as small, backtested multipliers; renormalize.
5. VOID from league rates adjusted by base/out state (sac bunt only with runners and < 2 outs, etc.).
6. Price: `mult = clamp(0.90 / p, min, max)`, `points = round(10 × mult)`.
7. Backtest: replay 2025 PA-by-PA using only data known before each PA. Report Brier, log loss, calibration per outcome, EV per outcome. Label every model "unvalidated" until it passes.

Raw batter-vs-pitcher history is left out of v1: even 30 PA is mostly noise. If the backtest shows it helps, it goes in v2.

## 5. Phases and tasks

**Phase 2 — Core game (replay-first)**
- Monorepo, Next.js, Tailwind, Vitest, Playwright, Zod, Supabase local (Docker) or a new free cloud project.
- Migrations: reference, games, game_events, at_bats, odds placeholders, predictions, settlements, ledger + RLS + `submit_prediction`.
- MLB Stats API adapter + replay adapter (download a game's feed once, replay 1×–60× with real timing).
- Ingestion: dedupe, ordering, stale-feed pause.
- At-bat state machine, lock, settlement, ledger awards (flat placeholder odds until Phase 3).
- Screens: Schedule, Live Game Center (diamond, cards, 5 tiles, countdown, recent plays), dev-only login.
- Tests: every event code, state machine, idempotency, out-of-order, corrections, RLS forbidden writes, a full game replayed end to end, Playwright at iPhone/Android sizes.

**Phase 3 — Odds engine:** stats import (Savant + Stats API season splits), park factors, model v1, snapshots, backtest CLI, calibration report, admin config versions.

**Phase 4 — Accounts and points:** Supabase Auth (email, Google, Apple), profiles, pick history, accuracy, streaks, ledger reconciliation job.

**Phase 5 — Competition:** leaderboards (incremental + nightly rebuild check), friends, private leagues, daily/weekly/season competitions.

**Phase 6 — Social:** watch parties (Realtime Broadcast + presence), chat with profanity filter and reports, reactions, notifications (in-app, web push, email), share cards.

**Phase 7 — Retention:** achievements, daily challenges, game recaps, profile analytics, offseason mode.

**Phase 8 — Production:** admin console, security review, Sentry, load test (10k virtual users on one at-bat with k6), Lighthouse, mobile QA, deploy (asks first).

**Phase 9 — Future sports:** interface docs and a stub showing how NFL "Next Play" plugs into `packages/core`. No implementation.

## 6. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| No commercial data license | Can't launch publicly | Adapter pattern; quotes before beta; private until licensed |
| MLB lockout delays 2027 season | No live games to test | Replay feed is the main test bed |
| Short pick window (end of last PA → first pitch can be well under a minute) | Users miss picks | Under-3-second UI; also open picks for the **on-deck** batter (voided if a pinch hitter replaces them) |
| TV/stream delay vs feed | TV viewers see the batter after lock | On-deck picks; show "locks at first pitch" clearly; measure real lag in replay/live tests |
| Feed lag lets stadium fans pick late | Unfair points | LATE check against provider first-pitch timestamp |
| Miscalibrated odds get farmed | Points inflation | Clamp multipliers; calibration monitoring; "unvalidated" label |
| Realtime fan-out at 10k users | Lag at lock | Realtime Broadcast per game channel (not row-change subscriptions); load test |
| Free-tier limits (Supabase pauses idle free projects) | Dev friction | Fine for dev; Pro (~$25/mo) only at launch, ask first |
| Gambling-law creep | Legal | No purchases, no prizes, no redeemable currency, ever, without a lawyer |
