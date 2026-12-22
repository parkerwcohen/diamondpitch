export type Outcome = "STRIKEOUT" | "WALK" | "IN_PLAY_OUT" | "HIT" | "HOME_RUN";
export const OUTCOMES: Outcome[] = ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN"];
export const LABELS: Record<Outcome, string> = {
  STRIKEOUT: "Strikeout", WALK: "Walk", IN_PLAY_OUT: "In-Play Out", HIT: "Hit", HOME_RUN: "Home Run",
};
export const SHORT: Record<Outcome, string> = { STRIKEOUT: "K", WALK: "BB", IN_PLAY_OUT: "OUT", HIT: "H", HOME_RUN: "HR" };

export interface TeamLite { abbreviation: string; name: string; short_name: string | null; provider_id: string }
export interface GameRow {
  id: string; status: string; detailed_status: string | null; scheduled_start: string; official_date: string;
  inning: number | null; half: "top" | "bottom" | null; outs: number; balls: number; strikes: number;
  runners: { first: boolean; second: boolean; third: boolean };
  home_score: number; away_score: number; current_at_bat_index: number | null; last_play_description: string | null;
  feed_state: "ok" | "stale" | "paused"; paused_reason: string | null; is_replay: boolean;
  home: TeamLite; away: TeamLite; venue: { name: string } | null;
}
export interface PlayerLite { full_name: string; bats: string | null; throws: string | null; primary_position: string | null }
export interface Snapshot {
  id: string; probabilities: Record<Outcome, number>; void_probability: number;
  multipliers: Record<Outcome, number>; points: Record<Outcome, number>; validated: boolean;
  model: { name: string } | null;
  inputs?: SnapshotInputs | null;
}
export interface StatLine { pa: number; k: number; bb: number; h: number; hr: number }
/** Subset of what the v1 model stores on each snapshot (see apps/worker/src/odds-v1.ts). */
export interface SnapshotInputs {
  asOf?: string;
  fallbackReason?: string;
  batter?: { vsHand: "L" | "R"; season: StatLine; prevSeason: StatLine };
  pitcher?: { vsSide: "L" | "R"; season: StatLine; prevSeason: StatLine };
  parkFactor?: number[] | null;
}
export interface AtBatRow {
  id: string; at_bat_index: number; inning: number | null; half: string | null; state: string;
  outcome: Outcome | null; result_code: string | null; result_description: string | null; void_reason: string | null;
  current_snapshot_id: string | null;
  batter: PlayerLite | null; pitcher: PlayerLite | null;
}
export interface PredictionRow {
  id: string; at_bat_id: string; outcome: Outcome; points_if_correct: number; status: string; points_awarded: number; void_reason: string | null;
}
