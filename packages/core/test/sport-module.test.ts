import { describe, expect, it } from "vitest";
import { checkSportModule, priceOutcomes, type MarketCore, type MarketEffect, type SportModule } from "../src";

/**
 * A made-up sport with nothing baseball-shaped in it: "Next Free Throw" (MAKE / MISS / BLOCKED_LANE_VIOLATION
 * voids). It exists only to prove the shared contract is not secretly baseball. It is not a planned product.
 */
type FT = "MAKE" | "MISS";
type FTEvent = { type: "SHOOTER_SET" } | { type: "RELEASE"; providerTs: string } | { type: "RESULT"; code: string; providerTs: string } | { type: "STOP" };
const ftCodes = (code: string) =>
  code === "made" ? ({ kind: "OUTCOME", outcome: "MAKE", resultCode: code } as const)
  : code === "missed" ? ({ kind: "OUTCOME", outcome: "MISS", resultCode: code } as const)
  : code === "review" ? ({ kind: "HOLD", reason: "replay_review", resultCode: code } as const)
  : ({ kind: "VOID", reason: "violation", resultCode: code } as const);

function ftTransition(s: MarketCore<FT>, e: FTEvent): { next: MarketCore<FT>; effects: MarketEffect<FT>[] } {
  const ignore = (reason: string) => ({ next: s, effects: [{ type: "IGNORED", reason } as const] });
  const settle = (base: MarketCore<FT>, code: string, correction: boolean) => {
    const r = ftCodes(code);
    if (r.kind === "HOLD") return { next: base, effects: [{ type: "HOLD", resultCode: code } as const] };
    const version = base.version + 1;
    const fx: MarketEffect<FT>[] = correction ? [{ type: "CORRECTION", fromCode: base.resultCode, toCode: code, version }] : [];
    if (r.kind === "VOID") return { next: { ...base, state: "VOIDED" as const, outcome: null, resultCode: code, version }, effects: [...fx, { type: "VOID", reason: r.reason, resultCode: code, version } as const] };
    return { next: { ...base, state: "SETTLED" as const, outcome: r.outcome, resultCode: code, version }, effects: [...fx, { type: "SETTLE", outcome: r.outcome, resultCode: code, version } as const] };
  };
  switch (e.type) {
    case "SHOOTER_SET": return s.state === "UPCOMING" ? { next: { ...s, state: "OPEN" }, effects: [] } : ignore("not_upcoming");
    case "RELEASE": return s.state === "OPEN" ? { next: { ...s, state: "LOCKED", lockedProviderTs: e.providerTs }, effects: [{ type: "LOCK", providerTs: e.providerTs }] } : ignore("not_open");
    case "STOP":
      if (s.state === "UPCOMING" || s.state === "OPEN") return { next: { ...s, state: "CANCELLED" }, effects: [{ type: "CANCEL", reason: "stopped" }] };
      if (s.state === "LOCKED") return { next: { ...s, state: "VOIDED", version: s.version + 1 }, effects: [{ type: "VOID", reason: "stopped", resultCode: null, version: s.version + 1 }] };
      return ignore("finished");
    case "RESULT": {
      if (s.state === "CANCELLED") return ignore("cancelled");
      if (s.state === "OPEN" || s.state === "UPCOMING") {
        const locked = { ...s, state: "LOCKED" as const, lockedProviderTs: e.providerTs };
        const r = settle(locked, e.code, false);
        return { next: r.next, effects: [{ type: "LOCK", providerTs: e.providerTs }, ...r.effects] };
      }
      if (s.state === "LOCKED") return settle(s, e.code, false);
      if (e.code === s.resultCode) return ignore("duplicate");
      return settle(s, e.code, true);
    }
  }
}

const freeThrow: SportModule<FT, MarketCore<FT>, FTEvent> = {
  sport: { id: "demo-ft", marketName: "Next Free Throw", outcomes: ["MAKE", "MISS"] },
  outcomeLabels: { MAKE: "Make", MISS: "Miss" },
  initialMarket: () => ({ state: "UPCOMING", outcome: null, resultCode: null, version: 0, lockedProviderTs: null }),
  transition: ftTransition,
  settleResultCode: ftCodes,
  samples: {
    open: { type: "SHOOTER_SET" },
    lock: (providerTs) => ({ type: "RELEASE", providerTs }),
    result: (code, providerTs) => ({ type: "RESULT", code, providerTs }),
    cancel: { type: "STOP" },
    codes: { outcome: { MAKE: "made", MISS: "missed" }, void: "lane_violation" },
  },
};

describe("sport module contract", () => {
  it("a non-baseball sport passes the conformance check", () => {
    expect(checkSportModule(freeThrow)).toEqual([]);
  });

  it("catches a sport that would break the shared engine", () => {
    // Bug 1: settles a second time on a duplicate result (would double-pay through the ledger).
    // Bug 2: uses the phone-independent but wrong lock time (time of the result instead of the release).
    const broken: typeof freeThrow = {
      ...freeThrow,
      transition: (s, e) => {
        if (e.type === "RESULT" && s.state === "SETTLED") return { next: { ...s, version: s.version + 1 }, effects: [{ type: "SETTLE", outcome: s.outcome!, resultCode: e.code, version: s.version + 1 }] };
        if (e.type === "RELEASE" && s.state === "OPEN") return { next: { ...s, state: "LOCKED", lockedProviderTs: null }, effects: [{ type: "LOCK", providerTs: e.providerTs }] };
        return ftTransition(s, e);
      },
    };
    const problems = checkSportModule(broken);
    expect(problems.some((p) => p.includes("duplicate result must be ignored"))).toBe(true);
    expect(problems.some((p) => p.includes("lock time must be the provider's"))).toBe(true);
  });

  it("rejects bad outcome lists", () => {
    const one = { ...freeThrow, sport: { ...freeThrow.sport, outcomes: ["MAKE"] as FT[] } };
    expect(checkSportModule(one).join(" ")).toContain("needs 2–8 outcomes");
    const unlabeled = { ...freeThrow, outcomeLabels: { MAKE: "Make" } as Record<FT, string> };
    expect(checkSportModule(unlabeled).join(" ")).toContain("MISS has no label");
  });

  it("one pricing rule for every sport", () => {
    const rule = { rewardFactor: 0.9, baseReward: 10, minMultiplier: 1, maxMultiplier: 50 };
    const p = priceOutcomes(["MAKE", "MISS"] as const, { MAKE: 0.75, MISS: 0.2, VOID: 0.05 }, rule);
    expect(p.probabilities.MAKE).toBeCloseTo(0.75 / 0.95);
    expect(p.points).toEqual({ MAKE: 11, MISS: 43 });
    expect(() => priceOutcomes(["MAKE", "MISS"] as const, { MAKE: 0.5, MISS: 0.4, VOID: 0 }, rule)).toThrow(/sum to 1/);
  });
});
