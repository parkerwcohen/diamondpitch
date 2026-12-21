import { describe, expect, it } from "vitest";
import { initialAtBat, transition, type AtBatEvent, type AtBatState } from "../src/index.js";

const T0 = "2025-09-01T23:00:00.000Z";
const T1 = "2025-09-01T23:00:20.000Z";
const T2 = "2025-09-01T23:01:30.000Z";

function run(events: AtBatEvent[], s: AtBatState = initialAtBat()) {
  const effects = [];
  for (const e of events) {
    const t = transition(s, e);
    s = t.next;
    effects.push(...t.effects);
  }
  return { s, effects };
}

describe("at-bat lifecycle", () => {
  it("UPCOMING -> OPEN -> LOCKED -> SETTLED", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "home_run", providerTs: T2 },
    ]);
    expect(s.state).toBe("SETTLED");
    expect(s.outcome).toBe("HOME_RUN");
    expect(s.lockedProviderTs).toBe(T1);
    expect(s.version).toBe(1);
    expect(effects.map((e) => e.type)).toEqual(["LOCK", "SETTLE"]);
  });

  it("intentional walk signal locks immediately", () => {
    const { s, effects } = run([{ type: "OPEN", batterId: "b1" }, { type: "IBB_SIGNALED", providerTs: T1 }]);
    expect(s.state).toBe("LOCKED");
    expect(effects).toEqual([{ type: "LOCK", providerTs: T1 }]);
  });

  it("automatic IBB arriving only as a result locks at the result time, then settles WALK", () => {
    const { s, effects } = run([{ type: "OPEN", batterId: "b1" }, { type: "RESULT", resultCode: "intent_walk", providerTs: T1 }]);
    expect(s.state).toBe("SETTLED");
    expect(s.outcome).toBe("WALK");
    expect(s.lockedProviderTs).toBe(T1);
    expect(effects.map((e) => e.type)).toEqual(["LOCK", "SETTLE"]);
  });

  it("second pitch (or duplicate pitch event) does not re-lock", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "FIRST_PITCH", providerTs: T2 },
    ]);
    expect(s.lockedProviderTs).toBe(T1);
    expect(effects.filter((e) => e.type === "LOCK")).toHaveLength(1);
  });

  it("void results void the at-bat (HBP)", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "hit_by_pitch", providerTs: T2 },
    ]);
    expect(s.state).toBe("VOIDED");
    expect(effects.at(-1)).toMatchObject({ type: "VOID", reason: "hit_by_pitch", version: 1 });
  });

  it("inning ending on a caught stealing during the at-bat voids it", () => {
    const { s } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "caught_stealing_2b", providerTs: T2 },
    ]);
    expect(s.state).toBe("VOIDED");
  });

  it("duplicate results settle exactly once", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "single", providerTs: T2 },
      { type: "RESULT", resultCode: "single", providerTs: T2 },
      { type: "RESULT", resultCode: "single", providerTs: T2 },
    ]);
    expect(effects.filter((e) => e.type === "SETTLE")).toHaveLength(1);
    expect(s.version).toBe(1);
  });

  it("out-of-order: result before pitch still locks then settles once; late pitch ignored", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "RESULT", resultCode: "strikeout", providerTs: T2 },
      { type: "FIRST_PITCH", providerTs: T1 },
    ]);
    expect(s.state).toBe("SETTLED");
    expect(effects.filter((e) => e.type === "LOCK")).toHaveLength(1);
    expect(effects.at(-1)).toMatchObject({ type: "IGNORED" });
  });
});

describe("pinch hitters", () => {
  it("before the first pitch: re-price, stay OPEN", () => {
    const { s, effects } = run([{ type: "OPEN", batterId: "b1" }, { type: "BATTER_CHANGED", batterId: "b2" }]);
    expect(s.state).toBe("OPEN");
    expect(s.batterId).toBe("b2");
    expect(effects).toEqual([{ type: "REPRICE", reason: "batter_changed", voidExistingPicks: true }]);
  });

  it("mid-at-bat (after lock): voids when the at-bat ends, even on a strikeout", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "BATTER_CHANGED", batterId: "b2" },
      { type: "RESULT", resultCode: "strikeout", providerTs: T2 },
    ]);
    expect(s.state).toBe("VOIDED");
    expect(effects.at(-1)).toMatchObject({ type: "VOID", reason: "pinch_hitter" });
  });
});

describe("pitching changes", () => {
  it("before lock: re-price, keep existing picks", () => {
    const { s, effects } = run([{ type: "OPEN", batterId: "b1" }, { type: "PITCHER_CHANGED", pitcherId: "p2" }]);
    expect(s.state).toBe("OPEN");
    expect(effects).toEqual([{ type: "REPRICE", reason: "pitcher_changed", voidExistingPicks: false }]);
  });
  it("mid-at-bat: nothing changes (picks already locked)", () => {
    const { s, effects } = run([{ type: "OPEN", batterId: "b1" }, { type: "FIRST_PITCH", providerTs: T1 }, { type: "PITCHER_CHANGED", pitcherId: "p2" }]);
    expect(s.state).toBe("LOCKED");
    expect(effects.at(-1)).toMatchObject({ type: "IGNORED" });
  });
});

describe("scorer rulings and corrections", () => {
  it("HOLD keeps the at-bat locked until the final code arrives", () => {
    let { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "os_ruling_pending_primary", providerTs: T2 },
    ]);
    expect(s.state).toBe("LOCKED");
    expect(s.onHold).toBe(true);
    expect(effects.at(-1)).toMatchObject({ type: "HOLD" });
    ({ s, effects } = run([{ type: "RESULT", resultCode: "double", providerTs: T2 }], s));
    expect(s.state).toBe("SETTLED");
    expect(s.onHold).toBe(false);
    expect(s.version).toBe(1);
  });

  it("hit changed to error after the fact: correction to VOIDED, version 2", () => {
    const settled = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "single", providerTs: T2 },
    ]).s;
    const { s, effects } = run([{ type: "RESULT", resultCode: "field_error", providerTs: T2 }], settled);
    expect(s.state).toBe("VOIDED");
    expect(s.version).toBe(2);
    expect(effects.map((e) => e.type)).toEqual(["CORRECTION", "VOID"]);
  });

  it("error changed to hit: correction to SETTLED HIT", () => {
    const voided = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "field_error", providerTs: T2 },
    ]).s;
    const { s, effects } = run([{ type: "RESULT", resultCode: "single", providerTs: T2 }], voided);
    expect(s.state).toBe("SETTLED");
    expect(s.outcome).toBe("HIT");
    expect(effects.map((e) => e.type)).toEqual(["CORRECTION", "SETTLE"]);
  });

  it("single changed to double: same outcome, no re-grade", () => {
    const settled = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T1 },
      { type: "RESULT", resultCode: "single", providerTs: T2 },
    ]).s;
    const { s, effects } = run([{ type: "RESULT", resultCode: "double", providerTs: T2 }], settled);
    expect(s.version).toBe(1);
    expect(s.resultCode).toBe("double");
    expect(effects.some((e) => e.type === "SETTLE" || e.type === "CORRECTION")).toBe(false);
  });
});

describe("cancellation (postponed / suspended / game ended mid-PA)", () => {
  it("OPEN at-bat is cancelled", () => {
    const { s } = run([{ type: "OPEN", batterId: "b1" }, { type: "CANCEL", reason: "postponed" }]);
    expect(s.state).toBe("CANCELLED");
  });
  it("LOCKED at-bat is voided", () => {
    const { s, effects } = run([
      { type: "OPEN", batterId: "b1" },
      { type: "FIRST_PITCH", providerTs: T0 },
      { type: "CANCEL", reason: "game_ended" },
    ]);
    expect(s.state).toBe("VOIDED");
    expect(effects.at(-1)).toMatchObject({ type: "VOID", reason: "game_ended" });
  });
  it("a result after cancellation is ignored", () => {
    const { s } = run([{ type: "OPEN", batterId: "b1" }, { type: "CANCEL", reason: "x" }, { type: "RESULT", resultCode: "single", providerTs: T1 }]);
    expect(s.state).toBe("CANCELLED");
  });
});
