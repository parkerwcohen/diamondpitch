# Phase 4 report: accounts, profiles, pick history, accuracy, streaks

## What was built
- **Guest → saved account.** Everyone plays instantly as a guest. "Save my progress" emails a 6-digit code; confirming it attaches the email to the *same* user, so every pick and point carries over. Sign in / sign out by code on any device. Email confirmation is required (without it Supabase applied email changes instantly).
- **Google / Apple** sign-in coded (guests link the identity, keeping progress) but **off** behind `NEXT_PUBLIC_AUTH_PROVIDERS` until the provider accounts exist.
- **Delete account:** server route (service role) anonymizes the profile, frees the email and bans the login. The append-only ledger is kept as an anonymous fan, so standings never change.
- **Profiles:** username (3–20, a–z 0–9 _; reserved and inappropriate names blocked, case-insensitive unique), display name, favorite team (30 MLB clubs, names only), badge color, stats visibility (everyone / friends* / only me), leaderboard opt-in. All writes go through `update_profile()` (validated, 10 changes/min). *Friends-only acts as private until Phase 5.
- **Stats:** accuracy (won + lost only; void and late are neutral), current and longest streak, per-outcome accuracy, games played. Accuracy is hidden as "not enough data" below 20 graded picks (10 per outcome). Updated inside the settlement transaction; scoring corrections rebuild from source.
- **Points:** today / week / season / all-time summed from the ledger on the server, by the game's official date (US Eastern). Shown on Home and Profile.
- **Screens:** Profile tab, Pick history (paged), Account.
- **Nightly reconciliation:** `npm run worker -- reconcile [--repair]` checks stats cache == full recompute, each prediction's points == its ledger rows, and no stuck picks. Repair rebuilds only the stats cache; the ledger is never modified. Every run is logged to `audit_log`.

## Tested (results)
| Check | Result |
|---|---|
| Unit + database tests (`npm run test:all`) | **178 passed** (was 157) |
| Playwright, iPhone 14 + Pixel 7 sizes | **20 passed** (was 8) |
| Typecheck, production build | clean |
| Reconcile on the whole local database | 118 fans, 0 mismatches |

New tests include:
- Stats on settlement, streaks across at-bats, a correction (single → error) rebuilding stats, and stats points always equaling the ledger.
- A real replayed game where every fan's incremental stats equal a full rebuild.
- Forbidden writes: fans cannot update or insert `user_stats` or write `profiles` directly, and cannot call internal functions (`anonymize_profile`, `points_summary`); anonymous users cannot call `my_summary`.
- Profile validation (taken, case-insensitive, reserved, inappropriate, bad format/color/visibility/team), partial updates, the rate limit, privacy (public vs private vs friends; you always see yourself), and deleted fans hidden.
- Reconcile detects injected drift, repairs it and leaves the ledger byte-for-byte unchanged.
- Browser: guest picks → saves by email code (same user id) → history and stats show → sign out → sign back in by code → same account; delete account blocks the old email; no sideways scrolling at phone sizes.

## Found and fixed during testing
- **Pick window too short in replays.** MLB stamps an at-bat's start ~4 s (median) before its first pitch, while plays are ~28 s apart. Replays now open the next batter 2 s after the previous play ends (leadoff: 20 s early). Earlier browser tests passed by luck.
- Email change without confirmation (security): turned confirmation on.
- Old replays kept running between browser tests: added a dev-only "stop replays" call.

## Not done / open
- ~~Live mode has the same short pick window~~ **Fixed after this report:** live mode now opens the next at-bat from the feed's due-up batter right after each play, with safety checks for half-inning changes and game end, and follow-up corrections for pitching changes and pinch hitters. Tested with hand-built feeds and through the real engine (186 tests); still to confirm during one real live game.
- Google and Apple sign-in are not switched on (accounts needed, see below).
- Real emails in production need an SMTP provider (Supabase's built-in sender is for testing only, a few emails per hour).

## Accounts, costs and settings needed
| Item | Cost | Needed for |
|---|---|---|
| Google Cloud OAuth client | free | Google sign-in |
| Apple Developer Program | **$99/yr** (not purchased; needs your OK) | Apple sign-in |
| SMTP provider (e.g. Resend, Postmark) | free tier usually enough to start | sign-in codes in production |
| `SUPABASE_SERVICE_ROLE_KEY` (server only) | — | account deletion |
| `NEXT_PUBLIC_AUTH_PROVIDERS` | — | turning Google/Apple buttons on |
