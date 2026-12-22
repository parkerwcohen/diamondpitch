import { OUTCOMES, PA_CLASSES, type Hand, type PaClass } from "@dp/baseball";
import type { RawProbabilities } from "./pricing";

/**
 * Model v1 — player-specific at-bat probabilities.
 *
 * 1. Batter rates vs this pitcher's hand, pitcher rates vs this batter's side.
 *    Current season to date + prior season (prior season down-weighted by wPrev).
 * 2. Empirical-Bayes shrinkage, two levels:
 *    overall rate  -> shrunk toward the league rate for the batter's side (k per class)
 *    platoon split -> shrunk toward (player overall × league platoon ratio) (kPlatoon per class)
 *    k is "how many PAs of league average we pretend the player already has".
 * 3. Odds-ratio (generalized log5) per class:  odds = O(batter) × O(pitcher) / O(league).
 * 4. Park factor (prior-season home vs road odds ratio for the home team, regressed by kPark)
 *    and base/out state factor (prior-season rate in that state vs league, regressed by kState).
 * 5. Back to probabilities and normalize so the six classes sum to 1.
 *
 * Everything is a pure function of counts so the backtest and the live worker
 * produce identical numbers. Counts are arrays in PA_CLASSES order.
 */
export const MODEL_V1 = "v1";

export type Counts = number[]; // length 6, PA_CLASSES order
export type Rates = number[];

export const zeroCounts = (): Counts => [0, 0, 0, 0, 0, 0];
export const classIndex = (c: PaClass): number => PA_CLASSES.indexOf(c);
export const total = (c: Counts): number => c.reduce((a, b) => a + b, 0);

export interface V1Params {
  name: string; // model version name, e.g. "v1"
  k: number[]; // shrinkage of a player's overall rate toward league, per class
  kPlatoon: number[]; // shrinkage of the platoon split toward the player's overall × league platoon ratio
  wPrev: number; // weight of a prior-season PA relative to a current-season PA
  kPark: number; // regression of park factors (PAs)
  kState: number; // regression of base/out state factors (PAs)
  /** v1.1 challengers. Absent or 0 = off, which is exactly v1. */
  adj?: V1Adjustments;
}

/** Log-odds slopes for weather and Statcast contact quality (v1.1). */
export interface V1Adjustments {
  tempHr: number; // per °F above 70, outdoors
  windHr: number; // per mph blowing out (negative component when blowing in)
  tempHit: number;
  barrelHr: number; // exponent on (player barrel rate / league)
  xbaHit: number; // exponent on (player xBA on contact / league)
  kContact: number; // shrinkage of contact quality, in batted balls
}

/** Defaults are the values tuned on 2024 (see docs/PHASE3_REPORT.md); tests do not depend on them. */
export const V1_DEFAULT_PARAMS: V1Params = {
  name: MODEL_V1,
  k: [25, 200, 300, 800, 300, 800],
  kPlatoon: [300, 300, 1000, 1000, 3000, 1000],
  wPrev: 0.6,
  kPark: 10000,
  kState: 10, // tuned optimum was 0 (raw state rates); 10 is identical in log loss and never yields a zero
};

/** v1.1 challenger: v1 + weather + Statcast contact quality. Adopted only if it beats v1 in the backtest. */
export const V11_DEFAULT_PARAMS: V1Params = {
  ...V1_DEFAULT_PARAMS,
  name: "v1.1",
  adj: { tempHr: 0.01, windHr: 0, tempHit: 0.002, barrelHr: 0.5, xbaHit: 0.25, kContact: 800 }, // tuned on 2024
};

export const MODEL_PARAMS: Record<string, V1Params> = { v1: V1_DEFAULT_PARAMS, "v1.1": V11_DEFAULT_PARAMS };

export interface PlayerCounts {
  /** vs this opponent hand */
  split: { cur: Counts; prev: Counts };
  /** vs everyone */
  all: { cur: Counts; prev: Counts };
}

export interface LeagueRef {
  matchup: Rates; // batter side s vs pitcher hand t
  batterSide: Rates; // batter side s vs all
  pitcherHand: Rates; // pitcher hand t vs all
  all: Rates;
}

export interface V1Features {
  stand: Hand;
  pThrows: Hand;
  batter: PlayerCounts;
  pitcher: PlayerCounts;
  league: LeagueRef;
  park: { home: Counts; road: Counts } | null;
  state: Counts | null; // prior-season counts in this base/out state
  weather?: { tempF: number | null; windMph: number | null; windOut: number; indoor: boolean } | null;
  contact?: { batter: QualityPair; pitcher: QualityPair; league: Quality } | null;
}

/** Contact quality accumulators: [battedBalls, barrels, xbaN, sumXba, hardHit (EV >= 95)]. */
export type Quality = number[];
export interface QualityPair { cur: Quality; prev: Quality }
export const zeroQuality = (): Quality => [0, 0, 0, 0, 0];

const CLAMP_LO = 1e-4;
const CLAMP_HI = 1 - 1e-4;
const clampP = (p: number) => Math.min(CLAMP_HI, Math.max(CLAMP_LO, p));
const odds = (p: number) => {
  const q = clampP(p);
  return q / (1 - q);
};

function effective(c: { cur: Counts; prev: Counts }, wPrev: number): Counts {
  return c.cur.map((v, i) => v + wPrev * c.prev[i]!);
}

function shrink(counts: Counts, prior: Rates, k: number[]): Rates {
  const n = total(counts);
  return counts.map((v, i) => (v + k[i]! * prior[i]!) / (n + k[i]!));
}

/** Shrunk rate of a player vs this opponent hand. */
export function playerRate(
  pc: PlayerCounts,
  overallPrior: Rates,
  platoonRatio: Rates,
  p: V1Params,
): { overall: Rates; split: Rates } {
  const overall = shrink(effective(pc.all, p.wPrev), overallPrior, p.k);
  const splitPrior = overall.map((r, i) => r * platoonRatio[i]!);
  const split = shrink(effective(pc.split, p.wPrev), splitPrior, p.kPlatoon);
  return { overall, split };
}

function regressedOddsRatio(a: Counts, b: Counts, league: Rates, k: number): number[] {
  const ra = shrink(a, league, league.map(() => k));
  const rb = shrink(b, league, league.map(() => k));
  return ra.map((r, i) => odds(r) / odds(rb[i]!));
}

const HIT_I = 3;
const HR_I = 4;

/** Multiplicative odds factors per class from weather and contact quality (all 1 when off). */
export function adjustments(f: V1Features, p: V1Params): number[] {
  const out = [1, 1, 1, 1, 1, 1];
  const a = p.adj;
  if (!a) return out;
  const w = f.weather;
  if (w && !w.indoor) {
    if (w.tempF !== null) {
      out[HR_I]! *= Math.exp(a.tempHr * (w.tempF - 70));
      out[HIT_I]! *= Math.exp(a.tempHit * (w.tempF - 70));
    }
    if (w.windMph !== null) out[HR_I]! *= Math.exp(a.windHr * w.windOut * w.windMph);
  }
  const c = f.contact;
  if (c && (a.barrelHr || a.xbaHit)) {
    const L = c.league;
    const lgBarrel = L[1]! / Math.max(1, L[0]!);
    const lgXba = L[3]! / Math.max(1, L[2]!);
    if (lgBarrel > 0 && lgXba > 0) {
      for (const pair of [c.batter, c.pitcher]) {
        const q = pair.cur.map((v, i) => v + p.wPrev * pair.prev[i]!);
        const barrel = (q[1]! + a.kContact * lgBarrel) / (q[0]! + a.kContact);
        const xba = (q[3]! + a.kContact * lgXba) / (q[2]! + a.kContact);
        out[HR_I]! *= Math.pow(barrel / lgBarrel, a.barrelHr);
        out[HIT_I]! *= Math.pow(xba / lgXba, a.xbaHit);
      }
    }
  }
  return out;
}

export interface V1Output {
  raw: RawProbabilities;
  batterRate: Rates;
  pitcherRate: Rates;
  parkFactor: number[] | null;
  stateFactor: number[] | null;
}

export function v1Probabilities(f: V1Features, p: V1Params = V1_DEFAULT_PARAMS): V1Output {
  const L = f.league;
  // Platoon ratios; an empty league cell (0/0) means "no platoon effect", never NaN.
  const ratio = (m: number, d: number) => (d > 0 && m > 0 ? m / d : 1);
  const bRatio = L.matchup.map((m, i) => ratio(m, L.batterSide[i]!));
  const pRatio = L.matchup.map((m, i) => ratio(m, L.pitcherHand[i]!));
  const batterRate = playerRate(f.batter, L.batterSide, bRatio, p).split;
  const pitcherRate = playerRate(f.pitcher, L.pitcherHand, pRatio, p).split;

  const parkFactor = f.park ? regressedOddsRatio(f.park.home, f.park.road, L.all, p.kPark) : null;
  const stateFactor = f.state
    ? shrink(f.state, L.all, L.all.map(() => p.kState)).map((r, i) => odds(r) / odds(L.all[i]!))
    : null;

  const adj = adjustments(f, p);
  const o = PA_CLASSES.map((_, i) => {
    let x = (odds(batterRate[i]!) * odds(pitcherRate[i]!)) / odds(L.matchup[i]!);
    if (parkFactor) x *= parkFactor[i]!;
    if (stateFactor) x *= stateFactor[i]!;
    x *= adj[i]!;
    return x;
  });
  const probs = o.map((x) => x / (1 + x));
  const sum = probs.reduce((a, b) => a + b, 0);
  const norm = probs.map((x) => x / sum);
  const raw = {} as RawProbabilities;
  PA_CLASSES.forEach((c, i) => ((raw as Record<string, number>)[c] = norm[i]!));
  return { raw, batterRate, pitcherRate, parkFactor, stateFactor };
}

/** Rates from counts (no shrinkage). Empty counts → NaN, callers must guard. */
export function ratesOf(c: Counts): Rates {
  const n = total(c);
  return c.map((v) => v / n);
}

export const OUTCOME_INDEX = OUTCOMES.map((o) => classIndex(o));
