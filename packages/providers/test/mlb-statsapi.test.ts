import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feedToEvents, gameInfoFromFeed, mapStatus, parseFeed } from "../src/index";
import { makeFeed } from "./fixture";

describe("feedToEvents (fixture)", () => {
  const events = feedToEvents(parseFeed(makeFeed({ includeCurrent: true })));
  const kinds = (i: number) => events.filter((e) => "atBatIndex" in e && e.atBatIndex === i).map((e) => e.kind);

  it("produces start, pitches and result for a normal at-bat", () => {
    expect(kinds(0)).toEqual(["AT_BAT_START", "PITCH", "PITCH", "PITCH", "AT_BAT_RESULT"]);
  });

  it("pitching change before the first pitch: starts vs the previous pitcher, then PITCHER_CHANGE", () => {
    const start = events.find((e) => e.kind === "AT_BAT_START" && e.atBatIndex === 1);
    expect(start && start.kind === "AT_BAT_START" && start.pitcher.providerId).toBe("100");
    expect(kinds(1)).toEqual(["AT_BAT_START", "PITCHER_CHANGE", "PITCH", "PITCH", "PITCH", "PITCH", "AT_BAT_RESULT"]);
  });

  it("pitch-clock violation becomes a non-pitch PITCH event (it locks the at-bat)", () => {
    const v = events.find((e) => e.kind === "PITCH" && e.atBatIndex === 1 && !e.isPitch);
    expect(v).toMatchObject({ callCode: "VP", isIntentionalBall: false, scoreboard: { balls: 1, strikes: 0 } });
  });

  it("pinch hitter: at-bat opens with the replaced batter, then BATTER_CHANGE", () => {
    const start = events.find((e) => e.kind === "AT_BAT_START" && e.atBatIndex === 2);
    expect(start && start.kind === "AT_BAT_START" && start.batter.fullName).toBe("Charlie Starter");
    const change = events.find((e) => e.kind === "BATTER_CHANGE");
    expect(change).toMatchObject({ atBatIndex: 2, batter: { providerId: "4" } });
  });

  it("intentional walk: VB automatic balls are flagged as the IBB signal", () => {
    const vb = events.filter((e) => e.kind === "PITCH" && e.atBatIndex === 3);
    expect(vb).toHaveLength(4);
    expect(vb.every((e) => e.kind === "PITCH" && e.isIntentionalBall)).toBe(true);
  });

  it("an in-progress at-bat has no result yet", () => {
    expect(kinds(4)).toEqual(["AT_BAT_START", "PITCH"]);
  });

  it("tracks the scoreboard (outs and runners after each result)", () => {
    const r1 = events.find((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === 1);
    expect(r1?.scoreboard).toMatchObject({ outs: 1, runners: { first: true, second: false, third: false } });
    const s4 = events.find((e) => e.kind === "AT_BAT_START" && e.atBatIndex === 4);
    expect(s4?.scoreboard).toMatchObject({ outs: 1, runners: { first: true, second: true, third: true } });
  });

  it("idempotency keys are unique; a changed result code gets a new key", () => {
    const keys = events.map((e) => e.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
    const corrected = feedToEvents(parseFeed(makeFeed({ ab0Result: "field_error" })));
    const a = events.find((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === 0)!;
    const b = corrected.find((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === 0)!;
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
  });

  it("game info and status mapping", () => {
    const info = gameInfoFromFeed(parseFeed(makeFeed()));
    expect(info).toMatchObject({ officialDate: "2025-09-20", home: { abbreviation: "HOM" }, venue: { name: "Test Park" }, status: "final" });
    expect(mapStatus({ abstractGameState: "Final", codedGameState: "D", detailedState: "Postponed" })).toBe("postponed");
    expect(mapStatus({ abstractGameState: "Live", codedGameState: "U", detailedState: "Suspended: Rain" })).toBe("suspended");
    expect(mapStatus({ abstractGameState: "Live", codedGameState: "I", detailedState: "Delayed: Rain" })).toBe("delayed");
    expect(mapStatus({ abstractGameState: "Preview", codedGameState: "P", detailedState: "Pre-Game" })).toBe("pregame");
    expect(mapStatus({ abstractGameState: "Preview", codedGameState: "S", detailedState: "Scheduled" })).toBe("scheduled");
  });
});

// Optional: runs only if a real feed has been downloaded into data/cache (git-ignored).
const REAL = new URL("../../../data/cache/776258.json", import.meta.url);
describe.skipIf(!existsSync(REAL))("feedToEvents (real 2025 game, cached locally)", () => {
  it("every completed plate appearance yields exactly one start and one result", () => {
    const feed = parseFeed(JSON.parse(readFileSync(REAL, "utf8")));
    const events = feedToEvents(feed);
    const plays = feed.liveData.plays.allPlays;
    expect(events.filter((e) => e.kind === "AT_BAT_START")).toHaveLength(plays.length);
    expect(events.filter((e) => e.kind === "AT_BAT_RESULT")).toHaveLength(plays.filter((p) => p.about.isComplete).length);
    const keys = events.map((e) => e.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
    const last = events.filter((e) => e.kind === "AT_BAT_RESULT").at(-1)!;
    expect(last.scoreboard).toBeDefined();
  });
});

describe("substitutions announced before the at-bat opens", () => {
  it("are folded into the opening matchup (no change events)", () => {
    const raw = makeFeed();
    const play = (raw.liveData.plays.allPlays as Array<{ playEvents: Array<{ startTime: string }>; about: { startTime: string } }>)[2]!;
    play.playEvents[0]!.startTime = new Date(Date.parse(play.about.startTime) - 5000).toISOString(); // PH before start
    const events = feedToEvents(parseFeed(raw));
    const start = events.find((e) => e.kind === "AT_BAT_START" && e.atBatIndex === 2);
    expect(start && start.kind === "AT_BAT_START" && start.batter.providerId).toBe("4");
    expect(events.some((e) => e.kind === "BATTER_CHANGE")).toBe(false);
  });
});
