import { describe, expect, it } from "vitest";
import { MlbLiveSource, parseFeed, ReplaySource, type FeedHealthUpdate, type GameEvent } from "../src/index";
import { makeFeed } from "./fixture";

function fakeClock(start = Date.UTC(2026, 11, 21, 18, 0, 0)) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

describe("ReplaySource", () => {
  it("emits info, live, every event in time order, then final; keys and ids are rebased", async () => {
    const clock = fakeClock();
    const src = new ReplaySource(parseFeed(makeFeed()), { speed: 10, runId: "t1", pregameMs: 5000, ...clock });
    const out: GameEvent[] = [];
    await src.run(async (e) => { out.push(e); });
    expect(out[0]!.kind).toBe("GAME_INFO");
    expect(out[0]).toMatchObject({ statsAsOf: "2025-09-20" }); // odds use history from before the ORIGINAL date
    expect(out[1]).toMatchObject({ kind: "GAME_STATUS", status: "live" });
    expect(out.at(-1)).toMatchObject({ kind: "GAME_STATUS", status: "final" });
    expect(out.every((e) => e.providerGameId === "replay-999001-t1")).toBe(true);
    expect(out.every((e) => e.idempotencyKey.startsWith("replay-999001-t1:"))).toBe(true);
    const ts = out.map((e) => Date.parse(e.providerTs));
    for (let i = 2; i < ts.length; i++) expect(ts[i]!).toBeGreaterThanOrEqual(ts[i - 1]!);
    // 170 s of game time + 20 s leadoff pick window at 10x = 19 s, plus 5 s pregame
    expect(ts.at(-2)! - Date.UTC(2026, 11, 21, 18, 0, 0)).toBe(5000 + 19000);
  });

  it("opens each at-bat right after the previous result, not seconds before its first pitch", async () => {
    const run = async (earlyOpen?: null) => {
      const out: GameEvent[] = [];
      await new ReplaySource(parseFeed(makeFeed()), { speed: 1, runId: "w", ...(earlyOpen === null ? { earlyOpen } : {}), ...fakeClock() }).run(async (e) => { out.push(e); });
      return out;
    };
    const windows = (out: GameEvent[]) => {
      const w: number[] = [];
      for (const s of out.filter((e) => e.kind === "AT_BAT_START") as Array<GameEvent & { atBatIndex: number }>) {
        const first = out.find((e) => e.kind === "PITCH" && e.atBatIndex === s.atBatIndex);
        if (first) w.push(Date.parse(first.providerTs) - Date.parse(s.providerTs));
      }
      return w;
    };
    const early = await run();
    const feed = await run(null);
    // Every pick window is at least as long as the feed's, and the leadoff gets 20 s more.
    windows(early).forEach((w, i) => expect(w).toBeGreaterThanOrEqual(windows(feed)[i]!));
    expect(windows(early)[0]! - windows(feed)[0]!).toBe(20_000);
    // Each start comes 2 s after the previous result, and order is preserved.
    const starts = early.filter((e) => e.kind === "AT_BAT_START") as Array<GameEvent & { atBatIndex: number }>;
    for (const s of starts.slice(1)) {
      const prev = early.find((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === s.atBatIndex - 1)!;
      expect(Date.parse(s.providerTs) - Date.parse(prev.providerTs)).toBeLessThanOrEqual(2000);
      expect(early.indexOf(s)).toBeGreaterThan(early.indexOf(prev));
    }
  });

  it("simulated outage reports stale then recovers", async () => {
    const clock = fakeClock();
    const health: FeedHealthUpdate[] = [];
    const src = new ReplaySource(parseFeed(makeFeed()), { speed: Infinity, runId: "t2", outage: { atAtBat: 2, durationMs: 60_000 }, ...clock });
    await src.run(async () => {}, async (h) => { health.push(h); });
    expect(health.map((h) => h.stale)).toEqual([true, false]);
  });

  it("can start mid-game", async () => {
    const out: GameEvent[] = [];
    await new ReplaySource(parseFeed(makeFeed()), { speed: Infinity, runId: "t3", fromAtBat: 3, ...fakeClock() }).run(async (e) => { out.push(e); });
    expect(out.filter((e) => e.kind === "AT_BAT_START").map((e) => (e as { atBatIndex: number }).atBatIndex)).toEqual([3]);
  });
});

describe("MlbLiveSource", () => {
  it("forwards only new events across polls, surfaces corrections, marks stale after outages", async () => {
    const clock = fakeClock();
    const feeds: Array<unknown | Error> = [
      makeFeed({ includeCurrent: true, status: "live" }),
      makeFeed({ includeCurrent: true, status: "live" }), // identical: nothing new
      new Error("boom"), new Error("boom"), new Error("boom"),
      makeFeed({ includeCurrent: true, status: "live", ab0Result: "field_error" }), // scoring change
      makeFeed({ includeCurrent: true, status: "live", ab0Result: "single" }), // ...and back again
      makeFeed({ includeCurrent: false, status: "final", ab0Result: "single" }),
    ];
    let i = 0;
    const src = new MlbLiveSource("999001", {
      pollMs: 10_000, staleAfterMs: 25_000, ...clock,
      fetcher: async () => { const f = feeds[Math.min(i++, feeds.length - 1)]; if (f instanceof Error) throw f; return parseFeed(f); },
    });
    const perPoll: number[] = [];
    const events: GameEvent[] = [];
    const health: FeedHealthUpdate[] = [];
    await src.run(async (e) => { events.push(e); }, async (h) => { health.push(h); perPoll.push(events.length); });

    expect(perPoll[1]).toBe(perPoll[0]); // second poll added nothing
    const results0 = events.filter((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === 0);
    expect(results0.map((e) => (e as { resultCode: string }).resultCode)).toEqual(["single", "field_error", "single"]);
    const keys = results0.map((e) => e.idempotencyKey);
    expect(new Set(keys).size).toBe(3); // the flip-back got a fresh key
    expect(health.some((h) => h.stale)).toBe(true);
    expect(health.at(-1)).toMatchObject({ ok: true, stale: false });
    expect(events.filter((e) => e.kind === "GAME_STATUS").map((e) => (e as { status: string }).status)).toEqual(["live", "final"]);
  });
});
