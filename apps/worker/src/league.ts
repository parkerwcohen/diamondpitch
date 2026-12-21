import type { Pool } from "pg";
import { z } from "zod";
import { fetchJson, STATSAPI_BASE } from "@dp/providers";
import { leagueAverageProbabilities, type LeagueTotals } from "@dp/odds";

const zTeamStats = z.object({
  stats: z.array(z.object({ splits: z.array(z.object({ stat: z.record(z.unknown()) })) })),
});

/** Sum every team's season hitting line into league totals (MLB Stats API). */
export async function fetchLeagueTotals(season: number): Promise<LeagueTotals> {
  const json = zTeamStats.parse(await fetchJson(`${STATSAPI_BASE}/api/v1/teams/stats?season=${season}&group=hitting&stats=season&sportIds=1`));
  const splits = json.stats[0]?.splits ?? [];
  if (splits.length < 30) throw new Error(`expected 30 teams for ${season}, got ${splits.length}`);
  const sum = (k: string) => splits.reduce((a, s) => a + Number(s.stat[k] ?? 0), 0);
  return {
    season,
    plateAppearances: sum("plateAppearances"),
    strikeOuts: sum("strikeOuts"),
    baseOnBalls: sum("baseOnBalls"),
    hits: sum("hits"),
    homeRuns: sum("homeRuns"),
    hitByPitch: sum("hitByPitch"),
    sacFlies: sum("sacFlies"),
    sacBunts: sum("sacBunts"),
    catchersInterference: sum("catchersInterference"),
  };
}

export async function storeLeagueTotals(pool: Pool, t: LeagueTotals): Promise<void> {
  await pool.query(
    `insert into public.league_season_rates (season, totals, probabilities, source) values ($1,$2,$3,'mlb-statsapi team stats')
     on conflict (season) do update set totals = excluded.totals, probabilities = excluded.probabilities, source = excluded.source`,
    [t.season, JSON.stringify(t), JSON.stringify(leagueAverageProbabilities(t))],
  );
}
