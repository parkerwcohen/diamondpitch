import type { RawProbabilities } from "./pricing.js";

/** Season totals for the whole league (from the provider's team stats). */
export interface LeagueTotals {
  season: number;
  plateAppearances: number;
  strikeOuts: number;
  baseOnBalls: number; // includes intentional walks
  hits: number; // includes home runs
  homeRuns: number;
  hitByPitch: number;
  sacFlies: number;
  sacBunts: number;
  catchersInterference: number;
}

/**
 * Model v0 ("placeholder"): every batter gets league-average odds.
 * Exists only so Phase 2 has real, data-derived prices; Phase 3 replaces it with
 * the player-specific model. Always labelled unvalidated.
 *
 * Known gap: reached-on-error and fielder's-choice-no-out are not in season totals,
 * so they sit inside IN_PLAY_OUT here (VOID is slightly understated). Phase 3
 * computes all six rates from play-by-play instead.
 */
export const LEAGUE_AVERAGE_MODEL = "v0-league-average";

export function leagueAverageProbabilities(t: LeagueTotals): RawProbabilities {
  const pa = t.plateAppearances;
  if (!(pa > 0)) throw new Error("plateAppearances must be > 0");
  const STRIKEOUT = t.strikeOuts / pa;
  const WALK = t.baseOnBalls / pa;
  const HOME_RUN = t.homeRuns / pa;
  const HIT = (t.hits - t.homeRuns) / pa;
  const VOID = (t.hitByPitch + t.sacFlies + t.sacBunts + t.catchersInterference) / pa;
  const IN_PLAY_OUT = 1 - STRIKEOUT - WALK - HOME_RUN - HIT - VOID;
  if (IN_PLAY_OUT <= 0) throw new Error("league totals are inconsistent");
  return { STRIKEOUT, WALK, IN_PLAY_OUT, HIT, HOME_RUN, VOID };
}
