import { describe, expect, it } from "vitest";
import { accuracy, applyPick, computeStats, emptyStats, normalizeStats, type GradedPick } from "../src/index";

const w = (outcome: GradedPick["outcome"] = "HIT"): GradedPick => ({ status: "won", outcome });
const l = (outcome: GradedPick["outcome"] = "HIT"): GradedPick => ({ status: "lost", outcome });
const v: GradedPick = { status: "void", outcome: "WALK" };
const late: GradedPick = { status: "late", outcome: "HOME_RUN" };

describe("pick stats", () => {
  it("counts accuracy on won + lost only", () => {
    const s = computeStats([w(), l(), v, late, w("STRIKEOUT")]);
    expect(s).toMatchObject({ graded: 3, correct: 2, voids: 1, lates: 1 });
    expect(s.byOutcome.HIT).toEqual({ picks: 2, correct: 1 });
    expect(s.byOutcome.STRIKEOUT).toEqual({ picks: 1, correct: 1 });
    expect(s.byOutcome.WALK).toEqual({ picks: 0, correct: 0 });
  });

  it("streaks: misses reset, voids and late picks do not break them", () => {
    const s = computeStats([w(), w(), v, w(), late, w(), l(), w()]);
    expect(s.longestStreak).toBe(4);
    expect(s.currentStreak).toBe(1);
  });

  it("incremental application equals the full fold, at every step", () => {
    const seq: GradedPick[] = [w(), l("WALK"), w("HOME_RUN"), v, w(), w(), late, l(), w("IN_PLAY_OUT")];
    let inc = emptyStats();
    seq.forEach((p, i) => {
      inc = applyPick(inc, p);
      expect(inc).toEqual(computeStats(seq.slice(0, i + 1)));
    });
  });

  it("applyPick never mutates its input", () => {
    const s = emptyStats();
    applyPick(s, w());
    expect(s).toEqual(emptyStats());
  });

  it("accuracy hides small samples", () => {
    expect(accuracy(5, 10)).toBeNull();
    expect(accuracy(10, 20)).toBe(0.5);
    expect(accuracy(3, 5, 5)).toBe(0.6);
    expect(accuracy(0, 0, 0)).toBeNull();
  });

  it("normalizes stored JSON", () => {
    expect(normalizeStats(null)).toEqual(emptyStats());
    const s = normalizeStats({ graded: "3" as unknown as number, byOutcome: { HIT: { picks: 2, correct: 1 } } as never });
    expect(s.graded).toBe(3);
    expect(s.byOutcome.HIT).toEqual({ picks: 2, correct: 1 });
    expect(s.byOutcome.WALK).toEqual({ picks: 0, correct: 0 });
  });
});
