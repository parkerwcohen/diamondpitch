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
- 2026-12-22: Everyone starts as a guest (anonymous auth). Saving progress attaches an email with a 6-digit code on the same user id, so picks and points carry over. Codes, not magic links, because links open in a different browser than an installed PWA.
- 2026-12-22: Email confirmation is required to attach an email (without it, Supabase applied an email change instantly, which would let anyone claim an address).
- 2026-12-22: Google/Apple sign-in are coded but off behind `NEXT_PUBLIC_AUTH_PROVIDERS` until the accounts exist (Apple needs the $99/yr developer program: not purchased).
- 2026-12-22: Deleting an account anonymizes the profile, frees the email and bans the login instead of hard-deleting: the ledger is append-only and league history must stay consistent.
- 2026-12-22: Accuracy counts only won + lost; void and late are neutral. A streak is consecutive wins; void/late don't break it. Accuracy hides below 20 graded picks (10 per outcome) and says "not enough data".
- 2026-12-22: `user_stats` is a cache updated in the settlement transaction; scoring corrections rebuild it from source. `npm run worker -- reconcile` proves cache == source and points == ledger, and can repair only the cache.
- 2026-12-22: Points by day/week/season use the game's official date in US Eastern time.
- 2026-12-22: "Friends only" profile visibility behaves as private until friends exist (Phase 5).
- 2026-12-22: Found in testing: MLB stamps an at-bat's start only ~4 s before the first pitch (median), while plays are ~28 s apart. Replays now open the next batter 2 s after the previous result (leadoff: 20 s early). Live mode still opens at MLB's timestamp: must switch to the feed's "due up" batter before launch.
- 2026-12-22: Fixed for live: the poller opens the next at-bat from the linescore's due-up batter and current pitcher as soon as the previous play is final (leadoff: as soon as the game is live). Only when the linescore's batting team is the one that should bat (it lags at half-inning changes: in the real Braves–Tigers feed it still showed Detroit's next batter after the final out), and never once the game could be over. A pitching change or pinch hitter announced before MLB creates the at-bat becomes a PITCHER_CHANGE (re-price; picks keep their odds) or BATTER_CHANGE (picks voided, re-pick allowed). If a game ends with an at-bat open, the engine already voids it.

- 2026-12-23: Leaderboards: one row per fan per period (day/week/month/season), updated in the settlement transaction; friends and league boards filter those rows. Corrections rebuild affected fans from the ledger; the nightly reconcile compares every row with the ledger.
- 2026-12-23: Movement arrows = rank now vs. rank before today's points (no arrows on the daily board). Season = calendar year.
- 2026-12-23: Opting out of leaderboards hides you from the global board and global competitions, not from friends or your leagues.
- 2026-12-23: League logos are color badges with initials (no image uploads to moderate). Invite codes are 8 characters without look-alike letters; join attempts are rate-limited so codes can't be guessed.
- 2026-12-23: Competitions freeze only when the period is over and every game in it is final and settled. Titles only, no prizes.

- 2026-12-23: Watch parties reveal picks only at the first pitch (who has picked is visible before that). A "Last at-bat" card shows the result and who called it, because the next at-bat opens seconds after a result.
- 2026-12-23: Chat filter: slurs refused (with look-alike spellings), swearing masked, links refused, whole-word matching so real names pass. 8 messages per 20 seconds.
- 2026-12-23: Every notification passes through the fan's per-type preferences in the database, so no code path can skip them. Push goes through an outbox the worker drains; devices that are gone are forgotten.
- 2026-12-23: Share cards are frozen snapshots created by a checked function, readable by link only. No logos or photos.
- 2026-12-23: Email notifications deferred: they need an email service account (ask before spending).

- 2026-12-24: Achievements and daily challenges give badges and progress only, never points. Points still come only from the scoring ledger.
- 2026-12-24: Badges are never taken back. If a scoring correction changes a game, its recap is rebuilt but earned badges stay.
- 2026-12-24: Daily challenges: 3 a day per fan, picked from 6 with a fixed shuffle (same 3 all day), progress computed from real picks on that day's games (Eastern time).
- 2026-12-24: Game recaps are built by the database the moment a game ends, so every fan's recap uses the same final numbers. Awards: Game Champion, Highest Accuracy (5+ graded picks), HR Hunter, Longest Streak (3+), Biggest Comeback (rank after 5 innings vs final, 3+ fans), First to 100 (ties share), Perfect Inning (every pick in an inning right, 3+).
- 2026-12-24: Analytics hides percentages on small samples: overall accuracy needs 20 graded picks, per-outcome 10. It shows "not enough data" instead.
- 2026-12-24: Monthly competitions added. Champion badges for daily, weekly, league and season winners.
- 2026-12-24: Animations: a setting with Match phone / On / Off, stored on the device and applied before the page draws. Off removes all animation; the home run burst is pointer-events: none, so it never blocks a tap.
- 2026-12-24: Existing local accounts weren't backfilled with badges (there are no production users yet).

- 2026-12-24: Admin tools: two roles (admin, moderator). Only admins pause games, void at-bats or change roles; nobody can change their own role. The first admin is granted from the server.
- 2026-12-24: Voiding an at-bat is queued and carried out by the worker under the game lock, so points reverse through the ledger exactly like a scoring correction. Every admin action goes to the audit log with a reason.
- 2026-12-24: Suspension bans the account in Supabase Auth from a server route (the database can't ban by itself).
- 2026-12-24: Security fixes: profiles readable only by their owner, trigger functions no longer callable, rate limits on analytics and blocking. Tests now fail if any table lacks RLS, any fan write grant appears, or a new function is callable that shouldn't be.
- 2026-12-24: Live updates moved from table change feeds to private Broadcast channels (database decides who can listen). Change feeds check every change against every viewer, which doesn't hold at 10,000.
- 2026-12-24: Settlement writes all picks in two bulk statements; badges and challenges run just after, in the background, so a 10,000-pick at-bat holds the game for about 2 seconds instead of 27.
- 2026-12-24: Global leaderboards store ranks, refreshed at most every 3 seconds after a settlement, instead of ranking everyone on every view. If stored ranks are over 30 seconds stale, the board falls back to live ranking.
- 2026-12-24: Game recaps rebuilt as joins: ending a 2,000-fan game went from 45 seconds to 0.4.
- 2026-12-24: The worker needs an always-on host (not Vercel). `npm run worker -- serve` follows the day's games by itself.

- 2026-12-26: Future sports: every sport is a short market that opens, locks on a feed event and settles to 2–8 outcomes. A sport plugs in its outcomes, state machine, result codes, odds model, data adapter and a Game Center panel; the ledger, lock rules, leaderboards, social and admin stay shared.
- 2026-12-26: `checkSportModule` is the bar any new sport must pass before shipping (settles exactly once, ignores duplicates, versioned corrections, provider lock time, no reopening). Baseball passes it.
- 2026-12-26: One pricing rule for all sports (`priceOutcomes`), proven identical to live baseball pricing.
- 2026-12-26: Database generalization is planned as additive steps (sports + outcomes tables, a markets view, then a markets table) with reconcile before and after; nothing is dropped without approval. Not built.
- 2026-12-26: Recommended next sport: NFL "Next Play" (clean pre-snap lock) over NBA (possessions too fast for feed delay). Needs licensed data first.

## Status
All 9 phases done. Phase 9 (architecture for future sports, plus the tested sport-module contract): see `docs/PHASE9_ARCHITECTURE.md`. Phase 8: `docs/PHASE8_REPORT.md`. Nothing is deployed.

## Known issues to check before launch
- Data licensing: the free MLB feeds are not licensed for commercial use (blocks a commercial launch).
- Realtime above ~2,000 live viewers on one game goes past Supabase Pro's 2,500 messages/second; see `docs/DEPLOY.md`.
- Watch one real live game to confirm how fast MLB updates the due-up batter after each play (the logic is tested on recorded and hand-built feeds only).

## Next step
Deploy a free private beta (needs your go-ahead and free Supabase/Vercel accounts plus a ~$7/month worker host), or keep polishing. A second sport waits on licensed data.
