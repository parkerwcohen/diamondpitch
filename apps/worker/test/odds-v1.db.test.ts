import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { GameEngine } from "../src/engine";
import { FallbackOddsProvider, V1OddsProvider } from "../src/odds-v1";
import { LeagueAverageOddsProvider } from "../src/odds-provider";
import { atBat, makeTestPool, newFan, scriptedGame } from "./helpers";

// Synthetic seasons far in the future so real loaded history is never touched.
const PRIOR = 2090;
const SEASON = 2091;
const GAME_DATE = `${SEASON}-06-15`;

let pool: pg.Pool;
beforeAll(async () => {
  pool = makeTestPool();
  await pool.query(`delete from public.plate_appearances where season in ($1, $2)`, [PRIOR, SEASON]);
  // 30,000 league PAs in the prior season: K 22%, BB 8%, OUT 45%, H 19%, HR 3%, VOID 3%.
  await pool.query(
    `insert into public.plate_appearances (game_pk, at_bat_number, game_date, season, batter_id, pitcher_id, stand, p_throws,
       home_team, away_team, outs, bases, event_code, cls)
     select 9000000000 + g, 1, $1::date, $2, 500000 + g % 300, 600000 + g % 200,
            case when g % 3 = 0 then 'L' else 'R' end, case when g % 4 = 0 then 'L' else 'R' end,
            case when g % 2 = 0 then 'HOM' else 'XXX' end, case when g % 2 = 0 then 'XXX' else 'HOM' end,
            g % 3, g % 8, 'x',
            case when g % 100 < 22 then 'STRIKEOUT' when g % 100 < 30 then 'WALK' when g % 100 < 75 then 'IN_PLAY_OUT'
                 when g % 100 < 94 then 'HIT' when g % 100 < 97 then 'HOME_RUN' else 'VOID' end
       from generate_series(1, 30000) g`,
    [`${PRIOR}-06-01`, PRIOR],
  );
  // Fixture batter #1 (bats R) vs left-handed pitchers this season: 100 PAs, 40 strikeouts, before the game date.
  await pool.query(
    `insert into public.plate_appearances (game_pk, at_bat_number, game_date, season, batter_id, pitcher_id, stand, p_throws,
       home_team, away_team, outs, bases, event_code, cls)
     select 9100000000 + g, 1, $1::date, $2, 1, 600001, 'R', 'L', 'XXX', 'YYY', 0, 0, 'x',
            case when g <= 40 then 'STRIKEOUT' else 'IN_PLAY_OUT' end
       from generate_series(1, 100) g`,
    [`${SEASON}-05-01`, SEASON],
  );
  // Same batter: 50 home runs ON the game date. Must be invisible (no same-day leakage).
  await pool.query(
    `insert into public.plate_appearances (game_pk, at_bat_number, game_date, season, batter_id, pitcher_id, stand, p_throws,
       home_team, away_team, outs, bases, event_code, cls)
     select 9200000000 + g, 1, $1::date, $2, 1, 600001, 'R', 'L', 'XXX', 'YYY', 0, 0, 'x', 'HOME_RUN'
       from generate_series(1, 50) g`,
    [GAME_DATE, SEASON],
  );
});
afterAll(async () => {
  if (!process.env.DP_KEEP) await pool.query(`delete from public.plate_appearances where season in ($1, $2)`, [PRIOR, SEASON]);
  await pool.end();
});

describe("model v1 on live games", () => {
  it("prices from history before the game date and freezes the inputs on the snapshot", async () => {
    const engine = new GameEngine(pool, { odds: new V1OddsProvider() });
    const g = scriptedGame({ officialDate: GAME_DATE });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const snap = (await pool.query(
      `select s.*, m.name as model from public.odds_snapshots s join public.model_versions m on m.id = s.model_version_id where s.id = $1`,
      [ab.current_snapshot_id],
    )).rows[0];
    expect(snap.model).toBe("v1");
    const mv = await pool.query(`select validated from public.model_versions where name = 'v1'`);
    expect(snap.validated).toBe(mv.rows[0].validated); // copied from the model version at snapshot time
    const inputs = snap.inputs;
    expect(inputs.asOf).toBe(GAME_DATE);
    expect(inputs.matchup).toMatchObject({ stand: "R", pThrows: "L", homeTeam: "HOM" });
    expect(inputs.batter.season).toEqual({ pa: 100, k: 40, bb: 0, h: 0, hr: 0 }); // the 50 same-day HRs are excluded
    expect(inputs.parkFactor).toHaveLength(6);
    const p = snap.probabilities;
    expect(p.STRIKEOUT).toBeGreaterThan(0.24); // league K ≈ 22.7% of non-void; a 40% K batter pulls it up
    // The synthetic HOM park saw twice as many HRs at home as on the road: a regressed boost, not 2x.
    expect(inputs.parkFactor[4]).toBeGreaterThan(1.2);
    expect(inputs.parkFactor[4]).toBeLessThan(2);
    const sum = Object.values(p as Record<string, number>).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 6);
  });

  it("falls back to league average, and says so, when no history is loaded", async () => {
    const engine = new GameEngine(pool, { odds: new FallbackOddsProvider(new V1OddsProvider(), new LeagueAverageOddsProvider()) });
    const g = scriptedGame({ officialDate: "2201-06-15" });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const snap = (await pool.query(
      `select s.inputs, m.name as model from public.odds_snapshots s join public.model_versions m on m.id = s.model_version_id where s.id = $1`,
      [ab.current_snapshot_id],
    )).rows[0];
    expect(snap.model).toBe("v0-league-average");
    expect(snap.inputs.fallbackReason).toMatch(/no plate_appearances history/);
  });

  it("fans cannot read or write the raw history table", async () => {
    const fan = await newFan();
    const read = await fan.client.from("plate_appearances").select("game_pk").limit(1);
    expect(read.data ?? []).toHaveLength(0);
    const write = await fan.client.from("plate_appearances").insert({ game_pk: 1, at_bat_number: 1 });
    expect(write.error).toBeTruthy();
  });
});
