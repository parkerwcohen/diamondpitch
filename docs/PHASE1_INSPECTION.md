# Phase 1 — Inspection Report

_Date: 2026-12-21_

## What exists

| Where | What |
|---|---|
| GitHub `parkerwcohen/diamondpitch` (`main`, 1 commit, 2026-03-25) | One file: `diamond-pitch-gameday.zip` (40 KB unzipped). Extracted copy now in `prototype/`. |
| Supabase account | One project, `boxscore` (us-east-1, Postgres 17), status **INACTIVE** (paused). Not referenced by the prototype. |
| Vercel account | Two Next.js projects: `boxscore`, `salessos`. Neither is Diamond Pitch. |

Note: the brief mentions `diamond-pitch-prototype.html`. That file is not in the repo or the session. The zip's `index.html` + `script.js` + `styles.css` is the only prototype found, and is what this report treats as the reference.

## The prototype (`prototype/`)

A static vanilla-JS page (no build step, no backend, no database, no auth).

**What works (by reading the code — the live MLB hosts are blocked in this environment, so not run):**
- Loads today's schedule from `statsapi.mlb.com/api/v1/schedule` in the browser, with a hard-coded Yankees–Giants fallback card.
- Game page: countdown to first pitch, score, inning, count, outs, bases, current batter/pitcher, last play text from `/api/v1.1/game/{gamePk}/feed/live`.
- Projected lineups with initials or MLB headshots.
- Pick one of **4** outcomes (Strikeout / In Play-Out / On Base / Home Run), "Lock Pick", then polls every 4 s and grades the at-bat.
- Odds bars for one hand-built game (`odds-data.json`): fixed baseline + optional batter-vs-pitcher blend.

**What's incomplete or wrong compared with the new spec:**

| Area | Prototype | Spec |
|---|---|---|
| Outcomes | 4; walks + hits merged as "On Base" | 5: K / BB / OUT / HIT / HR, plus VOID |
| Settlement | Sac fly/bunt and fielder's choice count as outs; HBP/error fall through to "nothing" | Those are VOID |
| Locking | User presses "Lock" whenever; client decides | Server locks at first pitch / IBB; client clock never trusted |
| Grading | In the browser, from whatever the browser fetched | Server-side, exactly once, idempotent |
| Odds | Hard-coded numbers for 4 players (e.g. `if (player.name === 'Aaron Judge')`), one game only | Model for every PA, empirical-Bayes + log5, frozen snapshots |
| BvP | Blends batter-vs-pitcher at ≥8 PA with 35% weight | 8–30 PA of BvP is mostly noise; v1 won't use raw BvP (see plan) |
| Points / users | None | Ledger, accounts, leaderboards |
| Assets | ESPN logo URLs + MLB headshots | **Not allowed** without a license; team-color badges instead |
| Timezone | "Today" from the device clock | Server time, ET slate date |

**Bugs spotted:**
- `resolveAtBat` can grade the wrong play if several plays arrive between polls; it can also return `null` forever for HBP/error, so the pick never resolves.
- `rerenderProjectedLineups()` re-binds click handlers and resets odds to Aaron Judge on every refresh.
- `inferPitcherTeam` only works for the 18 named players; every other batter gets no odds.
- Hard-coded `startTimeET` override for one game.

## Stack, data, auth, odds engine

- **Database:** none. **Auth:** none. **Backend:** none.
- **Data provider:** MLB Stats API, called directly from the browser (unlicensed for commercial use — see `DATA_PROVIDERS.md`).
- **Odds engine:** no real engine. The prototype's `calculateOdds` is a placeholder heuristic. Useful ideas to keep: pitcher-handedness splits, and showing *why* the odds are what they are ("Small BvP sample, so fallback drives the odds").

## Verdict

Treat the prototype as a UI and behaviour sketch. Nothing is worth porting line by line. Build fresh on the specified stack and keep the good UX ideas: one-tap game cards, a big countdown, the live strip, the odds bars with an explanatory note.

## Environment blockers found

- `statsapi.mlb.com` and `baseballsavant.mlb.com` were blocked by the cloud environment's network policy; both were allowed on 2026-12-21 (needed for the replay feed and backtest). Confirmed working by fetching the official event-type list.
- Context: **MLB owners locked out the players on Dec 2, 2026** after the CBA expired. Opening Day is scheduled for March 24–25, 2027 but may slip. Build and test everything against historical replay.
