# Phase 7 report: retention

## What was built
- **Achievements** (16 badges): First Call, On the Board, first home run call, 10 and 100 correct, 5 and 10 streaks, Perfect Inning, 500 and 1,000 points, Home Run Hunter, Comeback King, and Daily, Weekly, League and Season Champion. Awarded by the database or the worker, once each, with a notification and a friends-feed item. Page at `/achievements` with share cards; other fans' badges show on their profile (respecting privacy).
- **Daily challenges**: 3 a day from make 5 picks, 3 right in a row, call a home run, earn 100 points, play 3 games, beat a friend. Card on Home with progress bars; completion notifications.
- **Game recaps**: built when a game ends. Points, correct, missed, void, accuracy, best and toughest pick, longest streak, rank, friends in the game, and awards (Game Champion, Highest Accuracy, HR Hunter, Longest Streak, Biggest Comeback, First to 100, Perfect Inning). Shown on the game screen, shareable, rebuilt after scoring corrections.
- **Stats page** `/profile/stats`: totals, accuracy overall and by outcome, games, points per game, longest streak, best game, week and month, a points-per-day chart (tap a bar for details, table view underneath), filters by outcome, team, batter, pitcher and date. "Not enough data" instead of percentages on small samples.
- **Monthly competitions** and champion badges.
- **Animations**: points ticker, home run celebration, rank arrows, recap slide-in. Settings page with Match phone / On / Off.

## Tested
- 226 unit and database tests pass, including 9 new retention tests (badges once only, no self-awarding, privacy, challenge progress against real picks, recaps and awards for four fans, rebuild after a correction, analytics filters and small samples, monthly competitions, share cards).
- 38 browser tests pass on iPhone and Android sizes, including a replayed ninth inning: three correct picks, then the recap with Perfect Inning, badges, challenges and the stats page; and the animations off switch surviving a reload.
- Typecheck clean; production build passes. The chart was checked by screenshot with sample data; its color passed the palette validator on the card background.

## Left / limits
- Email notifications still deferred (needs an email service).
- Existing local test accounts didn't get badges backfilled.
- Odds still not labeled accurate; nothing is real money.

## Accounts, costs, keys
None new.
