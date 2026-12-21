import { createHash } from "node:crypto";
import { OUTCOMES, type Outcome } from "@dp/baseball";

/** Full model output: the five pickable outcomes plus VOID. Must sum to 1. */
export type RawProbabilities = Record<Outcome, number> & { VOID: number };

export interface OddsConfig {
  version: string;
  rewardFactor: number; // default 0.90
  baseReward: number; // default 10
  minMultiplier: number;
  maxMultiplier: number;
}

export const DEFAULT_ODDS_CONFIG: OddsConfig = {
  version: "cfg-1",
  rewardFactor: 0.9,
  baseReward: 10,
  minMultiplier: 1.0,
  maxMultiplier: 50,
};

export interface PricedOdds {
  /** Shown to users; VOID removed and the five renormalized so they sum to 1. */
  probabilities: Record<Outcome, number>;
  voidProbability: number;
  multipliers: Record<Outcome, number>;
  points: Record<Outcome, number>;
}

const EPS = 1e-9;

export function validateRaw(p: RawProbabilities): void {
  const vals = [...OUTCOMES.map((o) => p[o]), p.VOID];
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) throw new Error("probabilities must be finite and >= 0");
  const sum = vals.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`probabilities must sum to 1 (got ${sum})`);
  if (p.VOID >= 1) throw new Error("VOID probability must be < 1");
}

/**
 * multiplier = clamp(rewardFactor / p, min, max); points = round(baseReward * multiplier).
 * p is the probability conditional on the at-bat NOT voiding (voided picks are not counted),
 * so a calibrated model pays rewardFactor * baseReward (= 9) per counted pick on average,
 * whatever the user picks — before rounding and clamping.
 */
export function price(raw: RawProbabilities, cfg: OddsConfig = DEFAULT_ODDS_CONFIG): PricedOdds {
  validateRaw(raw);
  const nonVoid = 1 - raw.VOID;
  const probabilities = {} as Record<Outcome, number>;
  const multipliers = {} as Record<Outcome, number>;
  const points = {} as Record<Outcome, number>;
  for (const o of OUTCOMES) {
    const p = raw[o] / nonVoid;
    probabilities[o] = p;
    const m = Math.min(cfg.maxMultiplier, Math.max(cfg.minMultiplier, cfg.rewardFactor / Math.max(p, EPS)));
    multipliers[o] = Math.round(m * 100) / 100;
    points[o] = Math.round(cfg.baseReward * m);
  }
  return { probabilities, voidProbability: raw.VOID, multipliers, points };
}

/** Expected points per counted pick for each outcome, if the model's probabilities are true. */
export function expectedPoints(priced: PricedOdds): Record<Outcome, number> {
  const ev = {} as Record<Outcome, number>;
  for (const o of OUTCOMES) ev[o] = priced.probabilities[o] * priced.points[o];
  return ev;
}

/** Stable hash of model inputs, stored on the snapshot so any price can be reproduced. */
export function inputsHash(inputs: unknown): string {
  return createHash("sha256").update(canonicalJson(inputs)).digest("hex").slice(0, 32);
}

function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(v as object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
}
