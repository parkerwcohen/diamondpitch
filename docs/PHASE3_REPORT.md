# Phase 3 Report: Odds Engine v1

Date: 2026-12-22. Branch: `claude/phase1-plan`.

## Summary

Player-specific odds are live. Model **v1** passed every backtest check on the 2025 season, which it never saw during tuning, so its odds are now labelled **BACKTESTED** instead of UNVALIDATED. A challenger, **v1.1** (v1 + weather + Statcast contact quality), scored slightly better overall but failed the home-run points check, so it was **not adopted**.

## What was built

### 1. Play-by-play history (Baseball Savant)
- `npm run savant:download` fetches every regular-season plate appearance for 2023, 2024 and 2025 (184,376 / 182,765 / 183,245 PAs). It asks Savant for only the PA-ending pitch of each PA (4× fewer rows), in 18-day chunks under Savant's 25k-row cap. Chunks are cached, so a rerun resumes where it stopped.
- `npm run savant:verify` compares each season with MLB's official totals. **All three seasons match exactly** for PA, K, BB, H, HR, HBP, SF and SH. The only difference is `truncated_pa` (a PA cut short by a baserunning out), which MLB does not count and we settle as VOID.
- `npm run savant:load` upserts the data into a new `plate_appearances` table. RLS is on with no grants, so fans can't read or write it (tested).
- Raw data lives only in `data/cache/` (git-ignored). Only aggregate results are committed.

### 2. Model v1 (`packages/odds/src/model-v1.ts`)
Plain-English version: start from the league average for this lefty/righty matchup, nudge it toward what this batter does against this pitcher's hand and what this pitcher allows to this batter's side, trusting each player more as their sample grows, then adjust for the ballpark and the runners/outs situation.

1. **Inputs:** batter results vs the pitcher's hand, and pitcher results vs the batter's side. Uses this season to date plus last season; a last-season PA counts 0.6 of a current one.
2. **Empirical-Bayes shrinkage**, in two levels:
   - The player's overall rate is pulled toward the league rate. Each outcome has a prior weight `k`, which is how many league-average PAs the player starts with: K 25, BB 200, out 300, hit 800, HR 300, void 800. Strikeouts stabilise fast; hits on balls in play are mostly luck, so they need far more evidence.
   - The platoon split is pulled toward (player overall × league platoon ratio), with `kPlatoon` 300–3,000.
3. **Odds-ratio (log5)** per outcome: odds = batter odds × pitcher odds ÷ league odds. Then the six outcomes are normalized to sum to 1.
4. **Park factor:** the home team's prior-season home vs road results, regressed with 10,000 PAs of league average.
5. **Base/out state** (24 states): the prior season's league rates in that state. This is the largest single gain, because it captures intentional walks with first base open, sacrifice bunts and sacrifice flies. VOID probability therefore depends on the situation, as the spec asks.
6. **Pricing** is unchanged and versioned (`cfg-1`): shown probabilities exclude VOID; multiplier = 0.90/p clamped to [1, 50]; points = round(10 × multiplier).

The parameters were tuned by coordinate descent on 2024 log loss (`--tune`), with 2023 as the prior season. 2025 was used once, for the final test.

### 3. Backtest (`npm run backtest -- --season 2025 --model v1`)
- The season is replayed one game date at a time. Every PA sees only PAs from earlier dates plus the prior season: no same-day or future data. A unit test proves this, and the live worker uses the same rule (`game_date < game's date`).
- Metrics: log loss, Brier score (overall and per outcome), calibration in 10 equal-count bins per outcome (with an SVG chart), and points per counted pick per outcome versus the 9.0 target.
- The pass criteria were written into code before the test run (`PASS_CRITERIA`):
  - beat the league-average baseline on both log loss and Brier;
  - every outcome calibrated within 0.5 points in the large and with ECE ≤ 1%;
  - every outcome paying 9 ± 0.5 points per counted pick.
- `--save` records the full report and the validated flag in `model_versions`. A snapshot copies the flag at the moment it is frozen.

### 4. Live wiring
- The worker and the dev replay now use v1 (`V1OddsProvider`). It runs the exact same pure functions as the backtest, fed by SQL counts. If no history is loaded, it falls back to league average and records why in the snapshot.
- Each snapshot freezes its inputs (as-of date, matchup, both players' stat lines, shrunk rates, park and state factors), so any price can be reproduced and audited.
- **Replay fix:** replays are re-dated to today so they appear on the schedule. A new `games.stats_as_of` column keeps the original date, so a replay of 2025-09-20 is priced with history up to 2025-09-19 (it was first pricing "as of today", which I caught in the real-game check).
- **UI:** the player cards show the relevant split ("vs LHP: 185 PA · 29.2% K"). Odds info shows the model, a BACKTESTED/UNVALIDATED badge, a plain-English explanation, and a this-season/last-season stat table for both players. There are no photos or logos.

## Results (2025, 183,245 PAs, never seen in tuning)

Full report: `docs/backtests/v1-2025.md`. Chart: `docs/backtests/v1-2025-calibration.svg`.

| Check | v1 | Result |
|---|---|---|
| Log loss vs baseline | 1.39388 vs 1.43060 (−2.6%) | pass |
| Brier vs baseline | 0.69714 vs 0.70873 (−1.6%) | pass |
| Worst calibration in the large | 0.29 points (in-play out) | pass (≤ 0.5) |
| Worst ECE | 0.37% (in-play out) | pass (≤ 1%) |
| Points per counted pick | K 9.13 · BB 9.28 · Out 8.95 · Hit 8.90 · HR 8.93 | pass (9 ± 0.5) |

What −2.6% means: at-bats are very random, so even a perfect model would beat league average by only a few percent. The useful test is calibration. When v1 says 30% strikeout, about 30% are strikeouts, for every outcome across the whole range (see the chart). That is what makes the points fair.

**v1.1 challenger** (`docs/backtests/v1.1-2025.md`): log loss 1.39368, slightly better than v1. But home-run pickers would earn 8.44 points per pick, outside the 9 ± 0.5 band, so it is **not adopted**. The likely cause is that I centred the temperature effect at 70 °F, but the league averages already include typical summer heat, so warm days were counted twice. Fixing that and re-testing on 2025 would mean tuning on the test season, so it waits for a proper re-validation. Wind added nothing in tuning, probably because the direction text isn't relative to each park's layout.

## Tests run

| Suite | Result |
|---|---|
| Unit (`npm test`) | 119 pass: model math, shrinkage, park/state, no-leakage, metric formulas, Savant CSV parser, weather parser, v1.1 adjustments |
| Database (`npm run test:db`) | 38 pass: v1 snapshot from SQL, same-day data excluded, fallback, fans blocked from history, plus every Phase 2 test |
| Total `npm run test:all` | 157 pass |
| Typecheck | clean |
| Playwright (iPhone and Android sizes) | 8 pass, including the new odds-info / matchup-stats test |
| Real game replay (776258, Braves @ Tigers) | 79 snapshots, all v1, validated; K chance ranges 11.8–32.2%, HR 1.9–6.0% across hitters |
| Data check (`savant:verify`) | 2023, 2024, 2025 match official totals exactly |

## What's left / known limits
- **Daily refresh for a live season.** Run `savant:download` and `savant:load` for the current season once a day (each new day's chunk downloads fresh). A scheduled job for this belongs with deployment (Phase 9).
- **Times through the order** (optional in the spec): the data is loaded (`times_through_order`) but not modelled yet.
- **Weather and Statcast:** built and tested as v1.1 but not adopted (see above). A fixed v1.2 needs validating on a season it wasn't tuned on.
- The park factor uses the team's prior-season park. A team in a new or temporary park (for example the 2025 Rays and A's) gets a mostly neutral factor because of the heavy regression.
- The validated flag lives in each database. A fresh setup shows UNVALIDATED until `npm run backtest -- --season 2025 --model v1 --save` is run.

## Accounts, costs, licenses, environment variables
- **No new accounts and no money spent.** Baseball Savant and the MLB Stats API are free, but **licensed for personal and non-commercial use only**. A public launch still needs a licensed feed (Sportradar or SportsDataIO, see `docs/DATA_PROVIDERS.md`), and the model would need re-validating on that provider's data.
- No new environment variables. Behind a proxy, Node needs `NODE_USE_ENV_PROXY=1`, as before.
- Network hosts used: `baseballsavant.mlb.com` and `statsapi.mlb.com` (already allowed).
