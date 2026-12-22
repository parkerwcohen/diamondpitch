# Phase 5 report: leaderboards, friends, private leagues, competitions

## What was built
- **Leaderboards:** Everyone / Friends / each of your leagues × Today / Week / Month / Season. Points, accuracy (hidden under 20 graded picks), current streak, and movement arrows (your rank now vs. before today's points). Ties share a rank. If you're outside the top 50, your own row is pinned at the bottom. The board refreshes by itself whenever an at-bat settles.
- **How standings stay correct:** one row per fan per period, updated in the same database transaction as the points ledger. Friends and league boards filter those rows rather than copying them. A scoring correction rebuilds the affected fans' rows from the ledger. `npm run worker -- reconcile` compares every row with the ledger and can rebuild them; the ledger itself is never modified.
- **Friends:** search by username or name (blocked fans never appear); requests (asking someone who already asked you accepts automatically); accept, decline, cancel, remove; head-to-head (game-by-game W-L-T plus who was right on shared at-bats); "friends only" profile privacy now works.
- **Safety:** block (removes the friendship, cancels requests, hides you from each other everywhere) and report (reason + details into a moderation queue for the Phase 8 admin console).
- **Rate limits:** friend requests 20/hour, search 60/min, reports 10/day, league creation 5/day, league join attempts 30/hour (so invite codes can't be guessed).
- **Private leagues:** name, description and a color badge with initials as the logo. An 8-character invite code plus a share link that uses the phone's share sheet. Owner/admin/member roles, standings for every period, league champions, up to 100 members, and up to 10 leagues owned per fan.
  - Owners promote/demote admins and can transfer ownership. Admins edit settings, reset the code (old links stop working) and remove members.
  - Owners must transfer ownership before leaving, and can delete the league.
- **Competitions:** daily, weekly and season, global and per league. `npm run worker -- competitions` freezes results once the period is over and every game in it is final with nothing left to settle. Ties share first place, winners get a notification, and running it twice never duplicates anything. Titles only: no prizes or entry fees.
- **Navigation:** Games · Live · Ranks · Leagues · More (Profile, Friends, Pick history, Account).

## Tested (results)
| Check | Result |
|---|---|
| Unit + database tests | **202 passed** (was 186) |
| Playwright, iPhone 14 + Pixel 7 sizes | **28 passed** (was 20) |
| Typecheck, production build | clean |
| Reconcile on the whole local database | 321 fans, 0 leaderboard mismatches |

New tests include:
- Leaderboard rows after settlement and after a scoring correction; leaderboard == ledger for every fan in a real replayed game; drift detection and repair (ledger untouched).
- Ranking, ties, hidden accuracy, opt-out, the friends board including friends with zero points, movement arrows, and league boards limited to members.
- Every friend, block and report flow, and each rate limit.
- League roles: who can do what, dead old codes after a reset, full leagues, the owner-leave rule, and delete.
- Competitions wait for unfinished games; global vs. league results; ties; idempotency; notifications.
- Forbidden writes: 10 direct-write attempts by a normal fan (leaderboards, friendships, requests, league membership/ownership, competition results, blocks, internal functions) all refused, and no reading other fans' requests or leagues.
- Browser: two fans on two phones become friends, see each other's head-to-head and the friends board; one creates a league and the other joins by link; promote to admin; bad codes explained; an open leaderboard updates by itself when a pick settles.

## Found and fixed during testing
- Switching quickly between leaderboards could show the wrong one: a slower answer for "Everyone" could overwrite "Friends". Now only the latest request's answer is shown (leaderboards and league standings).

## Decisions
- Season = calendar year (season competitions freeze in January).
- Fans who turn off "show me on leaderboards" are hidden from the global board and global competitions, but still appear to friends and in leagues they joined.
- Competition results are frozen when the period closes; a rare scoring change after that updates the leaderboards but not the frozen result (the admin console in Phase 8 can re-run one).
- League logos are color badges with initials instead of image uploads, to avoid moderating images.

## Not done (later phases)
- Activity feeds, watch parties, reactions, push notifications, share cards: Phase 6.
- Friend challenges, daily challenges, achievements, recaps: Phase 7.
- Admin console to review reports: Phase 8.
- Leaderboard speed at very large scale (ranks are computed when the board is requested): part of the Phase 8 load test.

## Accounts, costs and settings needed
Nothing new. To run competitions and the nightly check in production, schedule `npm run worker -- competitions` and `npm run worker -- reconcile` once a night (part of Phase 8 deployment).
