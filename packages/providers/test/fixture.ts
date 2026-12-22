// A tiny hand-written feed in MLB Stats API shape (no real MLB data is committed to the repo).
const ts = (s: number) => new Date(Date.UTC(2025, 8, 20, 17, 0, s)).toISOString();
const pitch = (index: number, t: number, balls: number, strikes: number, code: string) => ({
  type: "pitch", isPitch: true, startTime: ts(t), index, count: { balls, strikes, outs: 0 }, details: { call: { code }, description: code },
});
const P = (id: number, fullName: string, bats = "R", throws = "R", pos = "1B") => ({
  [`ID${id}`]: { id, fullName, batSide: { code: bats }, pitchHand: { code: throws }, primaryPosition: { abbreviation: pos } },
});
const matchup = (batter: [number, string], pitcher: [number, string], post: Partial<Record<"postOnFirst" | "postOnSecond" | "postOnThird", object>> = {}) => ({
  batter: { id: batter[0], fullName: batter[1] }, pitcher: { id: pitcher[0], fullName: pitcher[1] }, batSide: { code: "R" }, pitchHand: { code: "R" }, ...post,
});

export interface DueUp { batter: [number, string]; pitcher: [number, string]; team: number }

export function makeFeed(overrides: { ab0Result?: string; includeCurrent?: boolean; status?: string; dueUp?: DueUp } = {}) {
  const allPlays: unknown[] = [
    {
      about: { atBatIndex: 0, halfInning: "top", inning: 1, startTime: ts(0), endTime: ts(30), isComplete: true },
      count: { balls: 1, strikes: 1, outs: 0 },
      matchup: matchup([1, "Alpha Batter"], [100, "Starter Pitcher"], { postOnFirst: { id: 1 } }),
      result: { eventType: overrides.ab0Result ?? "single", description: "Alpha singles.", awayScore: 0, homeScore: 0 },
      playEvents: [pitch(0, 10, 1, 0, "B"), pitch(1, 18, 1, 1, "C"), pitch(2, 28, 1, 1, "X")],
    },
    {
      about: { atBatIndex: 1, halfInning: "top", inning: 1, startTime: ts(30), endTime: ts(90), isComplete: true },
      count: { balls: 1, strikes: 3, outs: 1 },
      matchup: matchup([2, "Bravo Batter"], [101, "Relief Pitcher"], { postOnFirst: { id: 1 } }),
      result: { eventType: "strikeout", description: "Bravo strikes out.", awayScore: 0, homeScore: 0 },
      playEvents: [
        { type: "action", isPitch: false, startTime: ts(35), index: 0, count: { balls: 0, strikes: 0, outs: 0 }, details: { eventType: "pitching_substitution", description: "Pitching Change" }, player: { id: 101 }, replacedPlayer: null, position: { code: "1" } },
        { type: "no_pitch", isPitch: false, startTime: ts(60), index: 1, count: { balls: 1, strikes: 0, outs: 0 }, details: { code: "VP", call: { code: "VP" }, description: "Automatic Ball - Pitcher Pitch Timer Violation" } },
        pitch(2, 70, 1, 1, "S"), pitch(3, 75, 1, 2, "S"), pitch(4, 85, 1, 3, "S"),
      ],
    },
    {
      about: { atBatIndex: 2, halfInning: "top", inning: 1, startTime: ts(90), endTime: ts(140), isComplete: true },
      count: { balls: 4, strikes: 0, outs: 1 },
      matchup: matchup([4, "Pinch Hitter"], [101, "Relief Pitcher"], { postOnFirst: { id: 4 }, postOnSecond: { id: 1 } }),
      result: { eventType: "walk", description: "PH walks.", awayScore: 0, homeScore: 0 },
      playEvents: [
        { type: "action", isPitch: false, startTime: ts(95), index: 0, count: { balls: 0, strikes: 0, outs: 1 }, details: { eventType: "offensive_substitution", description: "Pinch-hitter" }, player: { id: 4 }, replacedPlayer: { id: 3 }, position: { code: "11" } },
        pitch(1, 110, 1, 0, "B"), pitch(2, 120, 2, 0, "B"), pitch(3, 130, 3, 0, "B"), pitch(4, 139, 4, 0, "B"),
      ],
    },
    {
      about: { atBatIndex: 3, halfInning: "top", inning: 1, startTime: ts(140), endTime: ts(170), isComplete: true },
      count: { balls: 4, strikes: 0, outs: 1 },
      matchup: matchup([5, "Echo Batter"], [101, "Relief Pitcher"], { postOnFirst: { id: 5 }, postOnSecond: { id: 4 }, postOnThird: { id: 1 } }),
      result: { eventType: "intent_walk", description: "Echo intentionally walked.", awayScore: 0, homeScore: 0 },
      playEvents: [1, 2, 3, 4].map((n) => ({ type: "no_pitch", isPitch: false, startTime: ts(160 + n), index: n - 1, count: { balls: n, strikes: 0, outs: 1 }, details: { code: "VB", call: { code: "VB" }, description: "Automatic Ball - Intentional" } })),
    },
  ];
  if (overrides.includeCurrent) {
    allPlays.push({
      about: { atBatIndex: 4, halfInning: "top", inning: 1, startTime: ts(170), isComplete: false },
      count: { balls: 0, strikes: 1, outs: 1 },
      matchup: matchup([6, "Foxtrot Batter"], [101, "Relief Pitcher"]),
      result: {},
      playEvents: [pitch(0, 180, 0, 1, "C")],
    });
  }
  return {
    gamePk: 999001,
    metaData: { timeStamp: "20250920_170300" },
    gameData: {
      datetime: { dateTime: ts(0), officialDate: "2025-09-20" },
      status: overrides.status === "live"
        ? { abstractGameState: "Live", codedGameState: "I", detailedState: "In Progress" }
        : { abstractGameState: "Final", codedGameState: "F", detailedState: "Final" },
      teams: { home: { id: 10, name: "Home Club", abbreviation: "HOM", teamName: "Homers" }, away: { id: 20, name: "Away Club", abbreviation: "AWY", teamName: "Awayers" } },
      venue: { id: 7, name: "Test Park" },
      players: { ...P(1, "Alpha Batter"), ...P(2, "Bravo Batter"), ...P(3, "Charlie Starter", "L"), ...P(4, "Pinch Hitter"), ...P(5, "Echo Batter"), ...P(6, "Foxtrot Batter"), ...P(100, "Starter Pitcher", "R", "L", "P"), ...P(101, "Relief Pitcher", "R", "R", "P") },
    },
    liveData: {
      plays: { allPlays },
      ...(overrides.dueUp ? {
        linescore: {
          offense: { batter: { id: overrides.dueUp.batter[0], fullName: overrides.dueUp.batter[1] }, team: { id: overrides.dueUp.team } },
          defense: { pitcher: { id: overrides.dueUp.pitcher[0], fullName: overrides.dueUp.pitcher[1] } },
        },
      } : {}),
    },
  };
}
