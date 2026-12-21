import { describe, expect, it } from "vitest";
import { OUTCOMES } from "@dp/baseball";
import { DEFAULT_ODDS_CONFIG, expectedPoints, inputsHash, leagueAverageProbabilities, price, type RawProbabilities } from "../src/index.js";

const RAW: RawProbabilities = { STRIKEOUT: 0.22, WALK: 0.085, IN_PLAY_OUT: 0.445, HIT: 0.195, HOME_RUN: 0.03, VOID: 0.025 };

describe("pricing", () => {
  it("renormalizes the five shown outcomes without VOID", () => {
    const p = price(RAW);
    const sum = OUTCOMES.reduce((a, o) => a + p.probabilities[o], 0);
    expect(sum).toBeCloseTo(1, 12);
    expect(p.voidProbability).toBe(0.025);
  });

  it("multiplier = 0.90 / p and points = round(10 * multiplier)", () => {
    const p = price(RAW);
    const pHit = 0.195 / 0.975; // 0.2
    expect(p.multipliers.HIT).toBeCloseTo(0.9 / pHit, 2);
    expect(p.points.HIT).toBe(Math.round(10 * (0.9 / pHit)));
    expect(p.points.HIT).toBe(45);
  });

  it("expected value per counted pick is ~9 for every outcome (before rounding/clamps)", () => {
    const ev = expectedPoints(price(RAW));
    for (const o of OUTCOMES) expect(Math.abs(ev[o] - 9)).toBeLessThan(0.5);
  });

  it("clamps extreme multipliers", () => {
    const tiny: RawProbabilities = { STRIKEOUT: 0.25, WALK: 0.1, IN_PLAY_OUT: 0.45, HIT: 0.1995, HOME_RUN: 0.0005, VOID: 0 };
    const p = price(tiny, DEFAULT_ODDS_CONFIG);
    expect(p.multipliers.HOME_RUN).toBe(50);
    expect(p.points.HOME_RUN).toBe(500);
    const certain: RawProbabilities = { STRIKEOUT: 0.97, WALK: 0.01, IN_PLAY_OUT: 0.01, HIT: 0.005, HOME_RUN: 0.005, VOID: 0 };
    expect(price(certain).multipliers.STRIKEOUT).toBe(1);
  });

  it("rejects bad inputs", () => {
    expect(() => price({ ...RAW, VOID: 0.5 })).toThrow(/sum to 1/);
    expect(() => price({ ...RAW, HIT: -0.1, IN_PLAY_OUT: 0.74 })).toThrow();
    expect(() => price({ ...RAW, HIT: Number.NaN })).toThrow();
  });

  it("config is honoured (different factor/base)", () => {
    const p = price(RAW, { ...DEFAULT_ODDS_CONFIG, rewardFactor: 0.8, baseReward: 20 });
    expect(p.points.HIT).toBe(Math.round(20 * (0.8 / 0.2)));
  });

  it("inputs hash is stable regardless of key order", () => {
    expect(inputsHash({ a: 1, b: { c: 2, d: 3 } })).toBe(inputsHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(inputsHash({ a: 1 })).not.toBe(inputsHash({ a: 2 }));
  });
});

describe("league-average placeholder model", () => {
  it("derives six probabilities summing to 1 from season totals", () => {
    const p = leagueAverageProbabilities({
      season: 2099, plateAppearances: 1000, strikeOuts: 220, baseOnBalls: 85, hits: 225, homeRuns: 30,
      hitByPitch: 11, sacFlies: 8, sacBunts: 3, catchersInterference: 1,
    });
    expect(p.STRIKEOUT).toBeCloseTo(0.22);
    expect(p.HIT).toBeCloseTo(0.195);
    expect(p.VOID).toBeCloseTo(0.023);
    expect(Object.values(p).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
});
