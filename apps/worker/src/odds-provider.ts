import type { PoolClient } from "pg";
import { LEAGUE_AVERAGE_MODEL, leagueAverageProbabilities, type LeagueTotals, type RawProbabilities } from "@dp/odds";

export interface OddsContext {
  gameId: string;
  atBatId: string;
  season: number;
  batterId: string | null;
  pitcherId: string | null;
}

export interface ModelOutput {
  modelName: string;
  raw: RawProbabilities;
  inputs: Record<string, unknown>;
}

/** Anything that can price an at-bat. Phase 3 adds the player-specific model behind this. */
export interface OddsProvider {
  compute(c: PoolClient, ctx: OddsContext): Promise<ModelOutput>;
}

/** v0: league-average odds from the latest season before (or equal to) the game's season. */
export class LeagueAverageOddsProvider implements OddsProvider {
  private cache = new Map<number, { season: number; totals: LeagueTotals }>();

  async compute(c: PoolClient, ctx: OddsContext): Promise<ModelOutput> {
    let hit = this.cache.get(ctx.season);
    if (!hit) {
      const r = await c.query(
        `select season, totals from public.league_season_rates where season < $1 order by season desc limit 1`,
        [ctx.season],
      );
      const fallback = r.rowCount ? r : await c.query(`select season, totals from public.league_season_rates order by season desc limit 1`);
      if (!fallback.rowCount) throw new Error("No league_season_rates rows. Run `npm run seed:league` first.");
      hit = { season: fallback.rows[0].season, totals: fallback.rows[0].totals as LeagueTotals };
      this.cache.set(ctx.season, hit);
    }
    return {
      modelName: LEAGUE_AVERAGE_MODEL,
      raw: leagueAverageProbabilities(hit.totals),
      inputs: { leagueSeason: hit.season, totals: hit.totals, batterId: ctx.batterId, pitcherId: ctx.pitcherId },
    };
  }
}
