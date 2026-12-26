# Phase 9: architecture for future sports

**Architecture only. No new sport is built, no database change is made.** This is the plan for adding a
second sport later without touching what makes Diamond Pitch trustworthy: the points ledger, the lock rules
and the security model.

## The idea in one line

Every sport is the same game: a short **market** opens ("what happens next?"), locks at a moment the data
feed reports, and settles to one of a few **outcomes**. Baseball's market is the at-bat. Football's would be
the play; basketball's the possession.

## What is already shared (stays exactly as is)

These never look at what sport it is. They only see picks, points and users.

- Points ledger, settlement versions and corrections (reversal + adjustment), nightly reconcile
- Pick rules: one checked server function, lock time from the provider, late picks, rate limits
- Leaderboards (day/week/month/season, global/friends/league), stored ranks, competitions and titles
- Profiles, guest accounts, sign-in, account deletion
- Friends, activity feed, watch parties, chat filtering, reports, blocks
- Notifications and web push
- Most achievements and challenges (accuracy, streaks, points, leagues). A few are baseball-only and become
  per-sport: HR Hunter, Perfect Inning, the "after 5 innings" comeback, the home-run challenge
- Admin console, audit log, security policies, live-update channels

## What each sport plugs in

| Part | Baseball today | A new sport provides |
|---|---|---|
| Outcomes and labels | 5 (Strikeout … Home Run) | 2–8 of its own |
| Market state machine | `at-bat-machine.ts` | its own, pure and tested, same effect list |
| Result-code mapping | MLB event types → outcome / void / hold | its feed's codes, every code tested |
| Odds model | v1 (splits, park, log5) | its own model and backtest; **same pricing rule** |
| Data provider adapter | MLB Stats API (dev only) | a **licensed** feed adapter + replay recorder |
| Game Center panel | count, bases, batter vs pitcher | down and distance, clock, etc. |

### The contract (built and tested in this phase)

`packages/core` now has `SportModule`, the exact list above as a TypeScript interface, plus two shared pieces:

- `priceOutcomes()`: the one pricing rule for every sport. A test proves it gives **identical** odds to the
  live baseball pricing on 2,000 random markets.
- `checkSportModule()`: the bar a sport must pass before any of its code ships. It drives the sport's
  state machine and checks what the ledger depends on. Every outcome must settle exactly once. Duplicate
  results must be ignored. Corrections re-settle at a new version and say so. Lock time comes from the
  provider. Cancels and voids behave, and nothing reopens.

Baseball is wrapped as the first module (`baseballModule`) and passes. A deliberately un-baseball-like demo
sport passes too, which shows the contract isn't secretly shaped around at-bats. A sport with a
double-pay bug or the wrong lock time fails with a clear message.

## Database plan (when a second sport is approved)

Today the tables say `at_bats` and the outcome is a fixed list of five. The change is **additive first,
destructive never without approval**:

1. **Add** `sports` (id, market name) and `sport_outcomes` (sport, code, label, sort order). Seed `mlb`.
2. **Add** `sport` to `games`, defaulting to `mlb`.
3. **Add** a generic `markets` view over `at_bats` (id, game, index, state, outcome as text) so shared code
   (leaderboards, recaps, admin, the web shell) can move to it one piece at a time.
4. `submit_prediction` checks the outcome against `sport_outcomes` for that game's sport instead of the
   five-value type. The lock, rate-limit and state checks don't change.
5. Only when a second sport is ready: a real `markets` table (sport-specific details in a `context` JSON
   column, checked by the sport module), with at-bats copied in and verified against the ledger. The old
   table stays until reconcile passes on both. Dropping anything is a separate, approved step.

The ledger's **math** doesn't change (awards, reversals, adjustments, one settlement per version). Its
**columns** do need the same treatment: `predictions` and `settlements` point at `at_bat_id` and store the
outcome as the five-value baseball type. Step 4 moves the outcome to checked text, and step 5 moves the
pointer to `market_id`, with reconcile run before and after to prove no point moved.

## Worker and app

- **Worker**: the engine becomes "load the sport module for this game, feed it events, apply its effects."
  The effect list (`LOCK`, `SETTLE`, `VOID`, `CORRECTION` …) is already the same for every sport, so the
  ledger, notifications and Broadcast code stay as they are. Each sport keeps its own provider adapter and
  replay recorder.
- **Web**: the Game Center splits into a shared shell (pick buttons from the outcome list, lock countdown,
  points, party, chat) and a small sport panel (the field/court graphic). Outcome labels and colors come from
  the module, so the pick screen needs no per-sport code.
- **Odds**: each sport gets its own model and backtest report, and keeps the same "not validated" label
  rule: no "accurate" claims before the backtest passes.

## Which sport next: NFL "Next Play"

My recommendation is football before basketball, because the lock moment is clean. A play has a hard
pre-snap window (the play clock gives about 25–40 seconds), and the snap is a clear lock event, like baseball's first
pitch. Basketball possessions flow into each other in a few seconds, so with real feed delay most fans
would be locked out before they could pick. The best argument for basketball: far more games (and nightly
in winter, when there's no baseball), which matters a lot for daily retention. A "Next Free Throw" side market
would be the safe way to try basketball later.

A possible NFL outcome list, for discussion only: Run · Pass complete · Pass incomplete/INT · Sack ·
Penalty voids. It needs testing against real play-by-play before anyone commits to it.

## Before any second sport: blockers

- **Licensed data.** The NFL's official data goes through Genius Sports (extended through the 2027–28 season).
  For the NBA, I only found an older arrangement with Sportradar and Genius Sports, so check that before
  relying on it. Either way it means a paid, signed deal, and the same rule applies as for baseball: no
  commercial launch on unlicensed data.
- **No league logos, team marks or player photos**, same as today.
- **Points only, never money**, same as today. Nothing about this design changes that.

## Rough effort, per sport (once data is licensed)

Module + tests: 1–2 weeks · provider adapter + replay recorder: 1–2 weeks · odds model + backtest: 2–4 weeks ·
Game Center panel: 1 week · database steps 1–4: a few days. These are planning numbers, not promises.
