import { z } from "zod";
import type {
  AtBatResultEvent, AtBatStartEvent, BatterChangeEvent, GameEvent, GameInfoEvent, GameStatus,
  PitchEvent, PitcherChangeEvent, PlayerRef, Runners, ScheduledGame, Scoreboard, TeamRef,
} from "./types";

/**
 * MLB Stats API adapter (development data source).
 * NOT licensed for commercial use — see docs/DATA_PROVIDERS.md.
 */
export const STATSAPI_BASE = "https://statsapi.mlb.com";

// ── Minimal runtime validation of the parts of the feed we rely on ──
const zCount = z.object({ balls: z.number(), strikes: z.number(), outs: z.number() }).partial();
const zPlayEvent = z.object({
  type: z.string(),
  isPitch: z.boolean().optional(),
  startTime: z.string().optional(),
  index: z.number(),
  count: zCount.optional(),
  details: z.object({
    eventType: z.string().optional(),
    description: z.string().optional(),
    code: z.string().optional(),
    call: z.object({ code: z.string().optional() }).optional(),
  }).passthrough(),
  player: z.object({ id: z.number() }).optional(),
  replacedPlayer: z.object({ id: z.number() }).nullable().optional(),
  position: z.object({ code: z.string() }).optional(),
}).passthrough();
const zPlay = z.object({
  about: z.object({
    atBatIndex: z.number(),
    halfInning: z.enum(["top", "bottom"]),
    inning: z.number(),
    startTime: z.string(),
    endTime: z.string().optional(),
    isComplete: z.boolean(),
  }),
  count: zCount,
  matchup: z.object({
    batter: z.object({ id: z.number(), fullName: z.string() }),
    pitcher: z.object({ id: z.number(), fullName: z.string() }),
    batSide: z.object({ code: z.string() }).optional(),
    pitchHand: z.object({ code: z.string() }).optional(),
    postOnFirst: z.unknown().optional(),
    postOnSecond: z.unknown().optional(),
    postOnThird: z.unknown().optional(),
  }).passthrough(),
  result: z.object({
    eventType: z.string().optional(),
    description: z.string().optional(),
    awayScore: z.number().optional(),
    homeScore: z.number().optional(),
  }).passthrough(),
  playEvents: z.array(zPlayEvent),
}).passthrough();
const zPerson = z.object({ id: z.number(), fullName: z.string() }).passthrough();
const zTeam = z.object({ id: z.number(), name: z.string(), abbreviation: z.string().optional(), teamName: z.string().optional() }).passthrough();
export const zFeed = z.object({
  gamePk: z.number(),
  metaData: z.object({ timeStamp: z.string().optional() }).passthrough().optional(),
  gameData: z.object({
    datetime: z.object({ dateTime: z.string(), officialDate: z.string() }).passthrough(),
    status: z.object({ abstractGameState: z.string(), codedGameState: z.string(), detailedState: z.string() }).passthrough(),
    teams: z.object({ home: zTeam, away: zTeam }),
    venue: z.object({ id: z.number(), name: z.string() }).passthrough().optional(),
    players: z.record(z.object({
      id: z.number(), fullName: z.string(),
      batSide: z.object({ code: z.string() }).optional(),
      pitchHand: z.object({ code: z.string() }).optional(),
      primaryPosition: z.object({ abbreviation: z.string() }).optional(),
    }).passthrough()).default({}),
  }).passthrough(),
  liveData: z.object({
    plays: z.object({ allPlays: z.array(zPlay).default([]) }).passthrough(),
    linescore: z.object({
      offense: z.object({ batter: zPerson.optional(), team: z.object({ id: z.number() }).passthrough().optional() }).passthrough().optional(),
      defense: z.object({ pitcher: zPerson.optional(), team: z.object({ id: z.number() }).passthrough().optional() }).passthrough().optional(),
    }).passthrough().optional(),
  }).passthrough(),
}).passthrough();
export type MlbFeed = z.infer<typeof zFeed>;

export function parseFeed(json: unknown): MlbFeed {
  return zFeed.parse(json);
}

// ── Status mapping ──
export function mapStatus(s: { abstractGameState: string; codedGameState: string; detailedState: string }): GameStatus {
  const d = s.detailedState.toLowerCase();
  switch (s.codedGameState) {
    case "D": return "postponed";
    case "C": return "cancelled";
    case "T": case "U": return "suspended";
    case "F": case "O": return "final";
  }
  if (d.includes("postponed")) return "postponed";
  if (d.includes("suspended")) return "suspended";
  if (d.includes("cancelled")) return "cancelled";
  if (d.includes("delay")) return "delayed";
  if (s.abstractGameState === "Live") return "live";
  if (s.abstractGameState === "Final") return "final";
  if (d.includes("pre-game") || d.includes("warmup")) return "pregame";
  return "scheduled";
}

const hand = (c?: string) => (c === "L" || c === "R" || c === "S" ? c : undefined);

function playerRef(feed: MlbFeed, id: number, fallbackName?: string): PlayerRef {
  const p = feed.gameData.players[`ID${id}`];
  return {
    providerId: String(id),
    fullName: p?.fullName ?? fallbackName ?? `Player ${id}`,
    bats: hand(p?.batSide?.code),
    throws: hand(p?.pitchHand?.code),
    position: p?.primaryPosition?.abbreviation,
  };
}

function teamRef(t: z.infer<typeof zTeam>): TeamRef {
  return { providerId: String(t.id), abbreviation: t.abbreviation ?? t.name.slice(0, 3).toUpperCase(), name: t.name, shortName: t.teamName };
}

export function gameInfoFromFeed(feed: MlbFeed): GameInfoEvent {
  const gd = feed.gameData;
  const pk = String(feed.gamePk);
  return {
    kind: "GAME_INFO",
    idempotencyKey: `${pk}:info`,
    providerGameId: pk,
    providerTs: gd.datetime.dateTime,
    officialDate: gd.datetime.officialDate,
    scheduledStart: gd.datetime.dateTime,
    home: teamRef(gd.teams.home),
    away: teamRef(gd.teams.away),
    venue: gd.venue ? { providerId: String(gd.venue.id), name: gd.venue.name } : undefined,
    status: mapStatus(gd.status),
    detailedStatus: gd.status.detailedState,
  };
}

const EMPTY: Runners = { first: false, second: false, third: false };

/**
 * Convert a full game feed into the ordered list of normalized events it implies.
 * The same function serves both modes:
 *  - replay: convert a finished game once, then emit the events on a clock;
 *  - live: convert the latest feed on every poll and drop events already seen
 *    (idempotency keys). A scoring change produces a new AT_BAT_RESULT key
 *    (the key includes the result code), which drives the correction path.
 */
export function feedToEvents(feed: MlbFeed): GameEvent[] {
  const pk = String(feed.gamePk);
  const out: GameEvent[] = [];
  const plays = [...feed.liveData.plays.allPlays].sort((a, b) => a.about.atBatIndex - b.about.atBatIndex);

  let inning = 0;
  let half: "top" | "bottom" = "top";
  let outs = 0;
  let runners: Runners = { ...EMPTY };
  let home = 0;
  let away = 0;
  const lastPitcherForHalf: Partial<Record<"top" | "bottom", number>> = {};

  for (const play of plays) {
    const a = play.about;
    const i = a.atBatIndex;
    if (a.inning !== inning || a.halfInning !== half) {
      inning = a.inning;
      half = a.halfInning;
      outs = 0;
      runners = { ...EMPTY };
    }
    const sb = (balls: number, strikes: number, o = outs, r = runners): Scoreboard => ({
      inning, half, outs: o, balls, strikes, runners: { ...r }, homeScore: home, awayScore: away,
    });

    const evs = [...play.playEvents].sort((x, y) => x.index - y.index);
    const startMs = Date.parse(a.startTime);
    // Substitutions announced before the at-bat opened are part of its opening matchup;
    // only those announced after it opened become BATTER_CHANGE / PITCHER_CHANGE events.
    const isPH = (e: (typeof evs)[number]) => e.details.eventType === "offensive_substitution" && e.position?.code === "11" && !!e.player;
    const isPC = (e: (typeof evs)[number]) => e.details.eventType === "pitching_substitution" && !!e.player;
    const before = (e: (typeof evs)[number]) => e.startTime !== undefined && Date.parse(e.startTime) <= startMs;
    const phAfter = evs.filter((e) => isPH(e) && !before(e));
    const pcAfter = evs.filter((e) => isPC(e) && !before(e));
    const phBefore = evs.filter((e) => isPH(e) && before(e)).at(-1);

    // Who was due up / on the mound when this at-bat opened.
    const startBatterId = phAfter[0]?.replacedPlayer?.id ?? phBefore?.player?.id ?? play.matchup.batter.id;
    const startPitcherId = pcAfter.length && lastPitcherForHalf[half] !== undefined ? lastPitcherForHalf[half]! : play.matchup.pitcher.id;

    out.push({
      kind: "AT_BAT_START",
      idempotencyKey: `${pk}:ab:${i}:start`,
      providerGameId: pk,
      providerTs: a.startTime,
      atBatIndex: i,
      inning,
      half,
      batter: playerRef(feed, startBatterId, startBatterId === play.matchup.batter.id ? play.matchup.batter.fullName : undefined),
      pitcher: playerRef(feed, startPitcherId, startPitcherId === play.matchup.pitcher.id ? play.matchup.pitcher.fullName : undefined),
      scoreboard: sb(0, 0),
    } satisfies AtBatStartEvent);

    let balls = 0;
    let strikes = 0;
    for (const e of evs) {
      const ts = e.startTime ?? a.startTime;
      const key = `${pk}:ab:${i}:ev:${e.index}`;
      const c = e.count ?? {};
      if (e.type === "pitch" && e.isPitch) {
        balls = c.balls ?? balls; strikes = c.strikes ?? strikes;
        out.push({
          kind: "PITCH", idempotencyKey: key, providerGameId: pk, providerTs: ts, atBatIndex: i, eventIndex: e.index,
          isPitch: true, isIntentionalBall: false, callCode: e.details.call?.code ?? e.details.code ?? "",
          description: e.details.description ?? "", scoreboard: sb(balls, strikes, c.outs ?? outs),
        } satisfies PitchEvent);
      } else if (e.type === "no_pitch") {
        // Pitch-clock violations (automatic ball/strike) and intentional-walk balls change the count.
        const nb = c.balls ?? balls; const ns = c.strikes ?? strikes;
        if (nb === balls && ns === strikes) continue;
        balls = nb; strikes = ns;
        const code = e.details.call?.code ?? e.details.code ?? "";
        out.push({
          kind: "PITCH", idempotencyKey: key, providerGameId: pk, providerTs: ts, atBatIndex: i, eventIndex: e.index,
          isPitch: false, isIntentionalBall: code === "VB", callCode: code,
          description: e.details.description ?? "", scoreboard: sb(balls, strikes, c.outs ?? outs),
        } satisfies PitchEvent);
      } else if (phAfter.includes(e)) {
        out.push({
          kind: "BATTER_CHANGE", idempotencyKey: key, providerGameId: pk, providerTs: ts, atBatIndex: i,
          batter: playerRef(feed, e.player!.id),
        } satisfies BatterChangeEvent);
      } else if (pcAfter.includes(e)) {
        out.push({
          kind: "PITCHER_CHANGE", idempotencyKey: key, providerGameId: pk, providerTs: ts, atBatIndex: i,
          pitcher: playerRef(feed, e.player!.id),
        } satisfies PitcherChangeEvent);
      }
    }
    lastPitcherForHalf[half] = play.matchup.pitcher.id;

    if (a.isComplete && play.result.eventType) {
      outs = play.count.outs ?? outs;
      runners = {
        first: Boolean(play.matchup.postOnFirst),
        second: Boolean(play.matchup.postOnSecond),
        third: Boolean(play.matchup.postOnThird),
      };
      home = play.result.homeScore ?? home;
      away = play.result.awayScore ?? away;
      out.push({
        kind: "AT_BAT_RESULT",
        idempotencyKey: `${pk}:ab:${i}:result:${play.result.eventType}`,
        providerGameId: pk,
        providerTs: a.endTime ?? evs.at(-1)?.startTime ?? a.startTime,
        atBatIndex: i,
        resultCode: play.result.eventType,
        description: play.result.description ?? "",
        scoreboard: sb(play.count.balls ?? balls, play.count.strikes ?? strikes, outs, runners),
      } satisfies AtBatResultEvent);
    }
  }
  return out;
}

/**
 * Live only: the next at-bat, from the feed's "due up" batter, as soon as the previous play is over.
 * MLB creates an at-bat entry only ~4 s before its first pitch; plays are ~28 s apart, so without this
 * fans would get almost no time to pick. Returns null unless every check passes:
 *  - the game is live and the last play is complete (or no play yet: the leadoff batter);
 *  - the game can't already be over;
 *  - the linescore's batting team is the team that should bat next (it lags at half-inning changes).
 * Uses the same idempotency key as the real AT_BAT_START, so the real one is then skipped.
 */
export function dueUpAtBat(feed: MlbFeed, nowIso: string): AtBatStartEvent | null {
  if (mapStatus(feed.gameData.status) !== "live") return null;
  const ls = feed.liveData.linescore;
  const batter = ls?.offense?.batter;
  const pitcher = ls?.defense?.pitcher;
  const battingTeam = ls?.offense?.team?.id;
  if (!batter || !pitcher || battingTeam === undefined) return null;

  const plays = [...feed.liveData.plays.allPlays].sort((a, b) => a.about.atBatIndex - b.about.atBatIndex);
  const last = plays.at(-1);
  let index = 0, inning = 1, half: "top" | "bottom" = "top", outs = 0, runners: Runners = { ...EMPTY }, home = 0, away = 0;
  if (last) {
    if (!last.about.isComplete || !last.result.eventType) return null;
    index = last.about.atBatIndex + 1;
    home = last.result.homeScore ?? 0;
    away = last.result.awayScore ?? 0;
    const endsHalf = (last.count.outs ?? 0) >= 3;
    const h = last.about.halfInning, n = last.about.inning;
    // Game over: home leads after the top of the 9th+, or the bottom of the 9th+ ends untied / with a walk-off.
    if (n >= 9 && ((h === "top" && endsHalf && home > away) || (h === "bottom" && (home > away || (endsHalf && home !== away))))) return null;
    if (endsHalf) {
      half = h === "top" ? "bottom" : "top";
      inning = h === "top" ? n : n + 1;
    } else {
      half = h; inning = n; outs = last.count.outs ?? 0;
      runners = { first: Boolean(last.matchup.postOnFirst), second: Boolean(last.matchup.postOnSecond), third: Boolean(last.matchup.postOnThird) };
    }
  }
  const expectedTeam = half === "top" ? feed.gameData.teams.away.id : feed.gameData.teams.home.id;
  if (battingTeam !== expectedTeam) return null;

  const pk = String(feed.gamePk);
  // Never earlier than the previous result, so events stay in order.
  const ts = last?.about.endTime && last.about.endTime > nowIso ? last.about.endTime : nowIso;
  return {
    kind: "AT_BAT_START",
    idempotencyKey: `${pk}:ab:${index}:start`,
    providerGameId: pk,
    providerTs: ts,
    atBatIndex: index,
    inning,
    half,
    batter: playerRef(feed, batter.id, batter.fullName),
    pitcher: playerRef(feed, pitcher.id, pitcher.fullName),
    scoreboard: { inning, half, outs, balls: 0, strikes: 0, runners, homeScore: home, awayScore: away },
  };
}

// ── HTTP ──
export async function fetchJson(url: string, { timeoutMs = 10_000, retries = 2 } = {}): Promise<unknown> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "diamond-pitch-dev" } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr;
}

export async function fetchFeed(gamePk: string | number): Promise<MlbFeed> {
  return parseFeed(await fetchJson(`${STATSAPI_BASE}/api/v1.1/game/${gamePk}/feed/live`));
}

const zSchedule = z.object({
  dates: z.array(z.object({
    games: z.array(z.object({
      gamePk: z.number(),
      gameDate: z.string(),
      officialDate: z.string(),
      status: z.object({ abstractGameState: z.string(), codedGameState: z.string(), detailedState: z.string() }),
      teams: z.object({ home: z.object({ team: zTeam }), away: z.object({ team: zTeam }) }),
      venue: z.object({ id: z.number(), name: z.string() }).optional(),
    }).passthrough()),
  })).default([]),
});

export async function fetchSchedule(date: string): Promise<ScheduledGame[]> {
  const json = zSchedule.parse(await fetchJson(`${STATSAPI_BASE}/api/v1/schedule?sportId=1&date=${date}&hydrate=team`));
  return (json.dates[0]?.games ?? []).map((g) => ({
    providerGameId: String(g.gamePk),
    officialDate: g.officialDate,
    scheduledStart: g.gameDate,
    home: teamRef(g.teams.home.team),
    away: teamRef(g.teams.away.team),
    venue: g.venue ? { providerId: String(g.venue.id), name: g.venue.name } : undefined,
    status: mapStatus(g.status),
    detailedStatus: g.status.detailedState,
  }));
}
