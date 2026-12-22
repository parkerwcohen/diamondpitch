import type { PoolClient } from "pg";
import { PA_CLASSES, type Hand } from "@dp/baseball";
import {
  buildV1Features,
  classIndex,
  keysForQuery,
  total,
  v1Probabilities,
  V1_DEFAULT_PARAMS,
  zeroCounts,
  type Counts,
  type V1Params,
  type V1Query,
} from "@dp/odds";
import { LeagueAverageOddsProvider, type ModelOutput, type OddsContext, type OddsProvider } from "./odds-provider";

/** Savant uses a few abbreviations that differ from the Stats API's. */
const SAVANT_TEAM: Record<string, string> = { ARI: "AZ", OAK: "ATH", CWS: "CWS", WSH: "WSH" };

export interface StatLine {
  pa: number;
  k: number;
  bb: number;
  h: number; // hits excluding HR
  hr: number;
}

const line = (c: Counts): StatLine => ({
  pa: total(c),
  k: c[classIndex("STRIKEOUT")]!,
  bb: c[classIndex("WALK")]!,
  h: c[classIndex("HIT")]!,
  hr: c[classIndex("HOME_RUN")]!,
});

/**
 * Model v1 on live games. Reads counts from public.plate_appearances with
 * game_date < the game's date — the same no-leakage rule the backtest uses —
 * and runs the exact same pure model code.
 */
export class V1OddsProvider implements OddsProvider {
  /** league / park / state counts only change once per day: cache per (season, date). */
  private shared = new Map<string, Map<string, Counts>>();

  constructor(private params: V1Params = V1_DEFAULT_PARAMS) {}

  async compute(c: PoolClient, ctx: OddsContext): Promise<ModelOutput> {
    const info = await c.query(
      `select coalesce(g.stats_as_of, g.official_date)::text as game_date,
              extract(year from coalesce(g.stats_as_of, g.official_date))::int as season,
              g.outs, g.runners, t.abbreviation as home_abbr,
              b.provider_id as batter_mlb, b.bats, p.provider_id as pitcher_mlb, p.throws
         from public.games g
         join public.teams t on t.id = g.home_team_id
         left join public.players b on b.id = $2
         left join public.players p on p.id = $3
        where g.id = $1`,
      [ctx.gameId, ctx.batterId, ctx.pitcherId],
    );
    if (!info.rowCount) throw new Error(`game ${ctx.gameId} not found`);
    const g = info.rows[0];
    const assumptions: string[] = [];
    let pThrows: Hand = g.throws === "L" ? "L" : "R";
    if (g.throws !== "L" && g.throws !== "R") assumptions.push("pitcher_hand_unknown_assumed_R");
    if (g.throws === "S") pThrows = "R";
    let stand: Hand;
    if (g.bats === "S") stand = pThrows === "R" ? "L" : "R"; // switch hitters bat opposite the pitcher
    else if (g.bats === "L" || g.bats === "R") stand = g.bats;
    else {
      stand = "R";
      assumptions.push("batter_side_unknown_assumed_R");
    }
    const runners = g.runners ?? {};
    const outs = typeof g.outs === "number" && g.outs < 3 ? g.outs : null;
    const q: V1Query = {
      season: g.season,
      batterId: Number(g.batter_mlb ?? -1),
      pitcherId: Number(g.pitcher_mlb ?? -1),
      stand,
      pThrows,
      homeTeam: g.home_abbr ? (SAVANT_TEAM[g.home_abbr] ?? g.home_abbr) : null,
      outs,
      bases: outs === null ? null : (runners.first ? 1 : 0) | (runners.second ? 2 : 0) | (runners.third ? 4 : 0),
    };

    const counts = new Map<string, Counts>();
    const bump = (key: string, cls: string, n: number) => {
      let a = counts.get(key);
      if (!a) counts.set(key, (a = zeroCounts()));
      a[PA_CLASSES.indexOf(cls as never)]! += n;
    };
    for (const [k, v] of await this.sharedCounts(c, q.season, g.game_date)) counts.set(k, v);

    const players = await c.query(
      `select 'b' as role, season, p_throws as hand, cls, count(*)::int as n from public.plate_appearances
        where batter_id = $1 and season in ($3, $3 - 1) and game_date < $4::date group by 2, 3, 4
       union all
       select 'p', season, stand, cls, count(*)::int from public.plate_appearances
        where pitcher_id = $2 and season in ($3, $3 - 1) and game_date < $4::date group by 2, 3, 4`,
      [q.batterId, q.pitcherId, q.season, g.game_date],
    );
    for (const r of players.rows) {
      const id = r.role === "b" ? q.batterId : q.pitcherId;
      bump(`${r.role}|${r.season}|${id}|${r.hand}`, r.cls, r.n);
      bump(`${r.role}|${r.season}|${id}|*`, r.cls, r.n);
    }

    const allowed = new Set(keysForQuery(q));
    const features = buildV1Features((k) => (allowed.has(k) ? counts.get(k) : undefined), q);
    const out = v1Probabilities(features, this.params);
    const prev = q.season - 1;
    const get = (k: string) => counts.get(k) ?? zeroCounts();
    return {
      modelName: this.params.name,
      raw: out.raw,
      inputs: {
        asOf: g.game_date,
        params: this.params,
        matchup: { stand, pThrows, homeTeam: q.homeTeam, outs: q.outs, bases: q.bases },
        assumptions,
        batter: {
          mlbId: q.batterId,
          vsHand: pThrows,
          season: line(get(`b|${q.season}|${q.batterId}|${pThrows}`)),
          prevSeason: line(get(`b|${prev}|${q.batterId}|${pThrows}`)),
          seasonAll: line(get(`b|${q.season}|${q.batterId}|*`)),
        },
        pitcher: {
          mlbId: q.pitcherId,
          vsSide: stand,
          season: line(get(`p|${q.season}|${q.pitcherId}|${stand}`)),
          prevSeason: line(get(`p|${prev}|${q.pitcherId}|${stand}`)),
          seasonAll: line(get(`p|${q.season}|${q.pitcherId}|*`)),
        },
        shrunk: { batter: out.batterRate, pitcher: out.pitcherRate },
        parkFactor: out.parkFactor,
        stateFactor: out.stateFactor,
      },
    };
  }

  private async sharedCounts(c: PoolClient, season: number, date: string): Promise<Map<string, Counts>> {
    const cacheKey = `${season}|${date}`;
    const hit = this.shared.get(cacheKey);
    if (hit) return hit;
    const m = new Map<string, Counts>();
    const bump = (key: string, cls: string, n: number) => {
      let a = m.get(key);
      if (!a) m.set(key, (a = zeroCounts()));
      a[PA_CLASSES.indexOf(cls as never)]! += n;
    };
    const r = await c.query(
      `select 'L' as kind, season, stand || p_throws as k1, null::int as k2, cls, count(*)::int as n
         from public.plate_appearances where season in ($1, $1 - 1) and game_date < $2::date group by 2, 3, 5
       union all
       select 'ph', season, home_team, null, cls, count(*)::int from public.plate_appearances
        where season = $1 - 1 group by 2, 3, 5
       union all
       select 'pr', season, away_team, null, cls, count(*)::int from public.plate_appearances
        where season = $1 - 1 group by 2, 3, 5
       union all
       select 'st', season, outs::text, bases, cls, count(*)::int from public.plate_appearances
        where season = $1 - 1 group by 2, 3, 4, 5`,
      [season, date],
    );
    for (const row of r.rows) {
      const key = row.kind === "st" ? `st|${row.season}|${row.k1}|${row.k2}` : `${row.kind}|${row.season}|${row.k1}`;
      bump(key, row.cls, row.n);
    }
    let leaguePa = 0;
    for (const [k, v] of m) if (k.startsWith("L|")) leaguePa += total(v);
    if (leaguePa === 0) throw new NoHistoryError(season);
    if (this.shared.size > 8) this.shared.clear();
    this.shared.set(cacheKey, m);
    return m;
  }
}

export class NoHistoryError extends Error {
  constructor(season: number) {
    super(`no plate_appearances history for season ${season} or ${season - 1}: run npm run savant:download and savant:load`);
  }
}

/** Use v1 when history is loaded; otherwise fall back (to v0) and say so in the inputs. */
export class FallbackOddsProvider implements OddsProvider {
  constructor(private primary: OddsProvider, private fallback: OddsProvider) {}
  async compute(c: PoolClient, ctx: OddsContext): Promise<ModelOutput> {
    try {
      return await this.primary.compute(c, ctx);
    } catch (e) {
      if (!(e instanceof NoHistoryError)) throw e;
      const out = await this.fallback.compute(c, ctx);
      return { ...out, inputs: { ...out.inputs, fallbackReason: e.message } };
    }
  }
}

/** What the worker and dev replay use: v1 with a v0 safety net. */
export function defaultOddsProvider(): OddsProvider {
  return new FallbackOddsProvider(new V1OddsProvider(), new LeagueAverageOddsProvider());
}
