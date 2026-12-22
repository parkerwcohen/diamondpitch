import type { ProviderEvent } from "@dp/core";

/**
 * The normalized internal model. Every provider adapter (MLB Stats API, replay,
 * later Sportradar) converts its data into these events; nothing downstream
 * knows which provider produced them.
 */

export type GameStatus =
  | "scheduled" | "pregame" | "live" | "delayed" | "suspended" | "postponed" | "final" | "cancelled";

export interface TeamRef { providerId: string; abbreviation: string; name: string; shortName?: string }
export interface PlayerRef { providerId: string; fullName: string; bats?: "L" | "R" | "S"; throws?: "L" | "R" | "S"; position?: string }
export interface VenueRef { providerId: string; name: string }
export interface Runners { first: boolean; second: boolean; third: boolean }

export interface Scoreboard {
  inning: number;
  half: "top" | "bottom";
  outs: number;
  balls: number;
  strikes: number;
  runners: Runners;
  homeScore: number;
  awayScore: number;
}

interface Base extends ProviderEvent {
  scoreboard?: Scoreboard;
}

export interface GameInfoEvent extends Base {
  kind: "GAME_INFO";
  officialDate: string; // YYYY-MM-DD
  scheduledStart: string; // ISO
  home: TeamRef;
  away: TeamRef;
  venue?: VenueRef;
  status: GameStatus;
  detailedStatus: string;
  sourceGameId?: string;
  /** Replays: the original game date, so odds use only history from before it. */
  statsAsOf?: string;
}

export interface GameStatusEvent extends Base {
  kind: "GAME_STATUS";
  status: GameStatus;
  detailedStatus: string;
}

export interface AtBatStartEvent extends Base {
  kind: "AT_BAT_START";
  atBatIndex: number;
  inning: number;
  half: "top" | "bottom";
  batter: PlayerRef;
  pitcher: PlayerRef;
}

export interface PitchEvent extends Base {
  kind: "PITCH";
  atBatIndex: number;
  eventIndex: number;
  /** false for pitch-clock violations and other automatic balls/strikes */
  isPitch: boolean;
  /** "Automatic Ball - Intentional": the intentional-walk signal */
  isIntentionalBall: boolean;
  callCode: string;
  description: string;
}

export interface BatterChangeEvent extends Base {
  kind: "BATTER_CHANGE";
  atBatIndex: number;
  batter: PlayerRef;
}

export interface PitcherChangeEvent extends Base {
  kind: "PITCHER_CHANGE";
  atBatIndex: number;
  pitcher: PlayerRef;
}

export interface AtBatResultEvent extends Base {
  kind: "AT_BAT_RESULT";
  atBatIndex: number;
  resultCode: string; // provider eventType, e.g. "single"
  description: string;
}

export type GameEvent =
  | GameInfoEvent
  | GameStatusEvent
  | AtBatStartEvent
  | PitchEvent
  | BatterChangeEvent
  | PitcherChangeEvent
  | AtBatResultEvent;

export interface ScheduledGame {
  providerGameId: string;
  officialDate: string;
  scheduledStart: string;
  home: TeamRef;
  away: TeamRef;
  venue?: VenueRef;
  status: GameStatus;
  detailedStatus: string;
}

/** Any source of game events: a live poller or a historical replay. */
export interface GameEventSource {
  /** Runs until the game ends or stop() is called. */
  run(onEvent: (e: GameEvent) => Promise<void>, onHealth?: (h: FeedHealthUpdate) => Promise<void>): Promise<void>;
  stop(): void;
}

export interface FeedHealthUpdate {
  providerGameId: string;
  ok: boolean;
  lagMs?: number;
  error?: string;
  /** true when the feed should be considered stale and predictions paused */
  stale: boolean;
}
