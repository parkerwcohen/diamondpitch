# Data Provider Report

_Researched 2026-12-21. Prices and terms change. Re-check before signing anything. This is not legal advice; get a lawyer before launch._

## TL;DR

- **Develop on the MLB Stats API + Baseball Savant + Retrosheet.** They are free and good, and fine for private, non-commercial building and testing.
- **Do not launch publicly on the MLB Stats API.** Its copyright notice limits use to individual, non-commercial, non-bulk use. A public app with users, even a free one, is a risk; one with ads or sponsors certainly is.
- **Sportradar is MLB's exclusive official data distributor** (partnership extended from the 2025 season, reported through 2032, covering Statcast too). For a licensed launch it is the default path. Pricing is sales-quoted only.
- **SportsDataIO** is the realistic startup alternative: commercial license covering display, caching and modelling. Quoted per client; one marketplace estimate puts a median contract around $16.5k/year (unverified).
- Build everything behind a provider adapter so the switch is a config change plus one new adapter file.

## Comparison

| | MLB Stats API | Sportradar (MLB v7) | SportsDataIO (MLB) | Retrosheet | Baseball Savant |
|---|---|---|---|---|---|
| Use | Live feed, schedule, rosters, PBP | Live feed, PBP, push stream | Live feed, PBP, stats | Historical PBP (decades) | Historical pitch-level Statcast |
| Commercial rights | **No** without an MLBAM license (notice: individual, non-commercial, non-bulk) | **Yes**, licensed (official) | **Yes**, licensed (display, store, model; no resale of raw feed) | Notice says any use incl. commercial, with the notice credited (site footer also says "All rights reserved" — confirm) | Not stated publicly; MLB property. Treat as non-commercial |
| Cost | Free, no key | Not published; sales quote. Trial: 30 days, 1,000 requests, 1 QPS | Not published; quoted by leagues and use case; unlimited calls | Free | Free |
| Latency | Fast in practice, no SLA | Real-time; push feeds for Realtime customers (not in self-serve trial) | "Real-time" with SLA on Leagues tier; no number published | N/A | N/A |
| Coverage | Everything incl. pitch data and `eventType` codes | Full MLB, official | Full MLB; PBP in the Leagues tier | Every PA back to the early 1900s | Pitches 2008+, Statcast 2015+ |
| Rate limits | Undocumented; be polite (≤1 req/2–5 s per live game) | 1 QPS on trial; contract-based | Unlimited per pricing page | N/A (downloads) | Search caps ~25k rows per query |
| Reliability | Good, unofficial, can change without notice | Contractual SLA | SLA on paid tier | Static files | Site can change |

## Recommendation

1. **Now (offseason, private dev):** MLB Stats API for schedules, live/replayed game feeds and the official `eventType` codes; Baseball Savant CSVs for Statcast; Retrosheet as a cross-check for backtests. Keep the app private (no public sign-ups).
2. **Before a public beta:** request quotes from Sportradar and SportsDataIO. Ask specifically about free-to-play prediction games, per-pitch latency, push feeds, historical seasons for backtesting, and student or startup pricing.
3. **Alternative worth trying:** email MLBAM about a license for the Stats API. Small projects rarely get one, but it costs nothing to ask.

## Legal risks to flag

- **Data license (highest risk).** Shipping a public product on unlicensed MLB data could bring a takedown or cease-and-desist. Mitigation: adapter pattern plus a license before launch.
- **Logos and photos.** The prototype hot-links ESPN logos and MLB headshots. Both are out. Use team names, abbreviations and colour badges. Even team names are trademarks: keep any use descriptive, never implying endorsement.
- **Player names and stats.** Courts have held that using MLB player names and stats in fantasy games is protected (CBC v. MLB Advanced Media, 8th Cir. 2007). That covers names and stats, **not** photos, logos or MLB's own data feed.
- **Gambling law.** Gambling generally needs three things: consideration (paying to play), chance and a prize. Diamond Pitch removes consideration and prize: free to play, points worth nothing, no cash-out, no purchasable currency, no prizes. Keep it that way. States are cracking down on "sweepstakes" and dual-currency models (California AB 831 took effect 2026-01-01; New York and Maine have similar laws). Never add a second currency, redeemable points or prize tiers without a lawyer. Also avoid gambling language in the UI ("bet", "wager", "sportsbook"): use "pick", "multiplier", "points".
- **Minors and privacy.** If under-18s can sign up, COPPA (under 13) and state privacy laws apply. Recommend 13+ in the terms and a birth-year gate.

## Sources

- [MLB Terms of Use](https://mlb.com/tou) · [MLB Stats API community docs](https://appac.github.io/mlb-data-api-docs) · [toddrob99/MLB-StatsAPI (references gdx.mlb.com copyright notice)](https://github.com/toddrob99/MLB-StatsAPI)
- [iGB: MLB and Sportradar expanded exclusive partnership](https://igamingbusiness.com/company-news/major-league-baseball-and-sportradar-announce-expanded-exclusive-partnership/) · [Nasdaq: Sportradar–MLB expansion](https://www.nasdaq.com/press-release/sportradars-expanded-partnership-major-league-baseball-set-benefit-fans-league-and) · [Sportradar 6-K (2026)](https://www.sec.gov/Archives/edgar/data/1836470/000110465926022552/tm267539d1_ex99-1.htm)
- [Sportradar: account and trial limits](https://developer.sportradar.com/getting-started/docs/your-account) · [Sportradar MLB push feeds](https://developer.sportradar.com/baseball/docs/mlb-ig-push) · [Sportradar MLB API basics](https://developer.sportradar.com/baseball/docs/mlb-ig-api-basics)
- [SportsDataIO pricing](https://sportsdata.io/pricing) · [SportsDataIO data rights](https://sportsdata.io/help/data-rights-and-licensing-questions) · [Vendr SportsDataIO estimate](https://www.vendr.com/marketplace/sportsdataio)
- [Retrosheet notice](https://www.retrosheet.org/notice.txt) · [pybaseball (Savant scraping)](https://github.com/jldbc/pybaseball)
- [DLA Piper: states prohibit dual-currency models (Mar 2026)](https://www.dlapiper.com/insights/publications/intellectual-property-news/2026/states-prohibit-dual-currency-game-models-key-implications) · [FKKS: California bans online sweepstakes](https://advertisinglaw.fkks.com/post/102lrox/california-bans-online-sweepstakes-casinos) · [WilmerHale gaming developments H2 2025](https://www.wilmerhale.com/en/insights/client-alerts/20250718-legal-developments-in-the-gaming-industry-first-half-of-2025)
- [Sportico: MLB offseason dates / CBA](https://www.sportico.com/leagues/baseball/2026/mlb-offseason-dates-free-agency-cba-lockout-1234956972/) · [CBS: lockout and Opening Day 2027](https://www.cbssports.com/mlb/news/mlb-lockout-opening-day-2027-predictions/)
