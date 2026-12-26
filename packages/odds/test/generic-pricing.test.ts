import { describe, expect, it } from "vitest";
import { priceOutcomes } from "@dp/core";
import { OUTCOMES } from "@dp/baseball";
import { DEFAULT_ODDS_CONFIG, price, type RawProbabilities } from "../src";

describe("shared pricing rule", () => {
  it("gives exactly the same odds as the live baseball pricing, for 2,000 random markets", () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 2000; i++) {
      const w = [...OUTCOMES.map(() => 0.001 + rand()), rand() * 0.1];
      const t = w.reduce((a, b) => a + b, 0);
      const raw = Object.fromEntries([...OUTCOMES, "VOID"].map((k, j) => [k, w[j]! / t])) as RawProbabilities;
      expect(priceOutcomes(OUTCOMES, raw, DEFAULT_ODDS_CONFIG)).toEqual(price(raw));
    }
  });
});
