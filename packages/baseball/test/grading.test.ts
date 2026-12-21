import { describe, expect, it } from "vitest";
import { gradePrediction, isLate, ledgerEntriesFor, type GradablePrediction } from "../src/index.js";

const LOCK = "2025-09-01T23:00:20.000Z";
const pick = (over: Partial<GradablePrediction> = {}): GradablePrediction => ({
  id: "p1", outcome: "HIT", pointsIfCorrect: 40, updatedAt: "2025-09-01T23:00:10.000Z", ...over,
});

describe("grading", () => {
  it("correct pick wins snapshot points", () => {
    expect(gradePrediction(pick(), { kind: "OUTCOME", outcome: "HIT" }, LOCK, 1000)).toEqual({ predictionId: "p1", status: "won", entitled: 40 });
  });
  it("wrong pick loses", () => {
    expect(gradePrediction(pick(), { kind: "OUTCOME", outcome: "STRIKEOUT" }, LOCK, 1000).status).toBe("lost");
  });
  it("void at-bat: no points, not counted", () => {
    expect(gradePrediction(pick(), { kind: "VOID", reason: "hit_by_pitch" }, LOCK, 1000)).toMatchObject({ status: "void", entitled: 0 });
  });
  it("pick changed after the real first pitch is LATE even if correct", () => {
    const late = pick({ updatedAt: "2025-09-01T23:00:21.500Z" });
    expect(gradePrediction(late, { kind: "OUTCOME", outcome: "HIT" }, LOCK, 1000)).toMatchObject({ status: "late", entitled: 0 });
  });
  it("grace window absorbs small clock skew", () => {
    expect(isLate("2025-09-01T23:00:20.900Z", LOCK, 1000)).toBe(false);
    expect(isLate("2025-09-01T23:00:21.001Z", LOCK, 1000)).toBe(true);
    expect(isLate("2025-09-01T23:00:21.001Z", null, 1000)).toBe(false);
  });
});

describe("ledger math (append-only)", () => {
  it("first settlement: a single award row, none for losses", () => {
    expect(ledgerEntriesFor("p1", 0, 40, false)).toEqual([{ predictionId: "p1", kind: "award", points: 40 }]);
    expect(ledgerEntriesFor("p1", 0, 0, false)).toEqual([]);
  });
  it("re-running a settlement appends nothing (idempotent)", () => {
    expect(ledgerEntriesFor("p1", 40, 40, false)).toEqual([]);
    expect(ledgerEntriesFor("p1", 40, 40, true)).toEqual([]);
  });
  it("correction won -> void: reversal only", () => {
    expect(ledgerEntriesFor("p1", 40, 0, true)).toEqual([{ predictionId: "p1", kind: "reversal", points: -40 }]);
  });
  it("correction lost -> won: adjustment only", () => {
    expect(ledgerEntriesFor("p1", 0, 25, true)).toEqual([{ predictionId: "p1", kind: "adjustment", points: 25 }]);
  });
  it("net balance after any chain of corrections equals the final entitlement", () => {
    const chain = [40, 0, 25, 25, 0, 40];
    let paid = 0;
    chain.forEach((entitled, i) => {
      for (const r of ledgerEntriesFor("p1", paid, entitled, i > 0)) paid += r.points;
      expect(paid).toBe(entitled);
    });
  });
});
