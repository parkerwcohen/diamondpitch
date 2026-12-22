import { describe, expect, it } from "vitest";
import { dueUpAtBat, MlbLiveSource, parseFeed, type GameEvent, type MlbFeed } from "../src/index";
import { makeFeed, type DueUp } from "./fixture";

const NOW = "2025-09-20T17:03:00.000Z";
const AWAY = 20, HOME = 10;
const foxtrot: DueUp = { batter: [6, "Foxtrot Batter"], pitcher: [101, "Relief Pitcher"], team: AWAY };

/** Live feed whose last play (index 3) is complete; optionally tweak that play. */
function feed(dueUp: DueUp | null = foxtrot, tweak?: (last: MlbFeed["liveData"]["plays"]["allPlays"][number]) => void, status = "live") {
  const f = parseFeed(makeFeed({ status, dueUp: dueUp ?? undefined }));
  tweak?.(f.liveData.plays.allPlays.at(-1)!);
  return f;
}

describe("dueUpAtBat", () => {
  it("opens the next at-bat from the due-up batter as soon as the previous play is final", () => {
    const e = dueUpAtBat(feed(), NOW)!;
    expect(e).toMatchObject({
      kind: "AT_BAT_START", idempotencyKey: "999001:ab:4:start", atBatIndex: 4, inning: 1, half: "top",
      batter: { providerId: "6", fullName: "Foxtrot Batter" }, pitcher: { providerId: "101" },
      scoreboard: { outs: 1, balls: 0, strikes: 0, runners: { first: true, second: true, third: true } },
    });
    // Same key as the real at-bat start, so the real one is skipped later.
    expect(e.idempotencyKey).toBe(`999001:ab:${e.atBatIndex}:start`);
  });

  it("waits while the current at-bat is still in progress, and when the game isn't live", () => {
    expect(dueUpAtBat(parseFeed(makeFeed({ status: "live", includeCurrent: true, dueUp: foxtrot })), NOW)).toBeNull();
    expect(dueUpAtBat(feed(foxtrot, undefined, "final"), NOW)).toBeNull();
    expect(dueUpAtBat(feed(null), NOW)).toBeNull(); // no linescore
  });

  it("after the third out it opens the next half only once the linescore shows the other team batting", () => {
    const threeOuts = (l: { count: { outs?: number } }) => { l.count.outs = 3; };
    expect(dueUpAtBat(feed(foxtrot, threeOuts), NOW)).toBeNull(); // linescore still shows the team that just batted
    const e = dueUpAtBat(feed({ ...foxtrot, team: HOME }, threeOuts), NOW)!;
    expect(e).toMatchObject({ atBatIndex: 4, inning: 1, half: "bottom", scoreboard: { outs: 0, runners: { first: false, second: false, third: false } } });
  });

  it("never opens an at-bat after the game is over", () => {
    type Last = Parameters<NonNullable<Parameters<typeof feed>[1]>>[0];
    const set = (inning: number, half: "top" | "bottom", outs: number, home: number, away: number) => (l: Last) => {
      l.about.inning = inning; l.about.halfInning = half; l.count.outs = outs; l.result.homeScore = home; l.result.awayScore = away;
    };
    const top = { ...foxtrot, team: AWAY }, bottom = { ...foxtrot, team: HOME };
    expect(dueUpAtBat(feed(bottom, set(9, "top", 3, 3, 2)), NOW)).toBeNull(); // home leads after the top of the 9th
    expect(dueUpAtBat(feed(top, set(9, "bottom", 3, 5, 6)), NOW)).toBeNull(); // away wins (like the real Braves game)
    expect(dueUpAtBat(feed(top, set(10, "bottom", 1, 4, 3)), NOW)).toBeNull(); // walk-off
    expect(dueUpAtBat(feed(bottom, set(9, "top", 3, 2, 3)), NOW)).not.toBeNull(); // home trails: bottom 9th happens
    expect(dueUpAtBat(feed(top, set(9, "bottom", 3, 3, 3)), NOW)).toMatchObject({ inning: 10, half: "top" }); // tied: extras
  });

  it("opens the leadoff at-bat before any play exists", () => {
    const f = feed();
    f.liveData.plays.allPlays = [];
    expect(dueUpAtBat(f, NOW)).toMatchObject({ atBatIndex: 0, inning: 1, half: "top", scoreboard: { outs: 0, homeScore: 0, awayScore: 0 } });
  });
});

describe("MlbLiveSource with early open", () => {
  it("opens early once, corrects a pitching change during the break, and skips the real start", async () => {
    let t = Date.parse(NOW);
    const polls = [
      makeFeed({ status: "live", dueUp: foxtrot }),
      makeFeed({ status: "live", dueUp: foxtrot }), // nothing new
      makeFeed({ status: "live", dueUp: { ...foxtrot, pitcher: [100, "Starter Pitcher"] } }), // reliever swap announced
      makeFeed({ status: "live", includeCurrent: true, dueUp: foxtrot }), // real at-bat: pitcher 101 after all
      makeFeed({ status: "final" }),
    ];
    let i = 0;
    const src = new MlbLiveSource("999001", {
      pollMs: 4000, now: () => t, sleep: async (ms) => { t += ms; },
      fetcher: async () => parseFeed(polls[Math.min(i++, polls.length - 1)]),
    });
    const events: GameEvent[] = [];
    await src.run(async (e) => { events.push(e); });
    const ab4 = events.filter((e) => "atBatIndex" in e && e.atBatIndex === 4);
    expect(ab4.map((e) => e.kind)).toEqual(["AT_BAT_START", "PITCHER_CHANGE", "PITCHER_CHANGE", "PITCH"]);
    expect(ab4.filter((e) => e.kind === "AT_BAT_START")).toHaveLength(1);
    expect((ab4[1] as { pitcher: { providerId: string } }).pitcher.providerId).toBe("100");
    expect((ab4[2] as { pitcher: { providerId: string } }).pitcher.providerId).toBe("101");
    // The early start came on the first poll (at its clock time), long before MLB's own entry.
    expect(ab4[0]!.providerTs).toBe(NOW);
  });

  it("a pinch hitter announced for the due-up batter becomes a BATTER_CHANGE", async () => {
    let t = Date.parse(NOW);
    const polls = [
      makeFeed({ status: "live", dueUp: { ...foxtrot, batter: [3, "Charlie Starter"] } }),
      makeFeed({ status: "live", includeCurrent: true, dueUp: foxtrot }), // Foxtrot actually bats
      makeFeed({ status: "final" }),
    ];
    let i = 0;
    const events: GameEvent[] = [];
    await new MlbLiveSource("999001", { pollMs: 4000, now: () => t, sleep: async (ms) => { t += ms; }, fetcher: async () => parseFeed(polls[Math.min(i++, polls.length - 1)]) })
      .run(async (e) => { events.push(e); });
    const ab4 = events.filter((e) => "atBatIndex" in e && e.atBatIndex === 4);
    expect(ab4.map((e) => e.kind)).toEqual(["AT_BAT_START", "BATTER_CHANGE", "PITCH"]);
    expect((ab4[1] as { batter: { providerId: string } }).batter.providerId).toBe("6");
  });
});
