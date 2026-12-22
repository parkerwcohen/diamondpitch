import type { Outcome } from "./outcomes";
import { settleResultCode } from "./outcomes";

/** Six classes the odds model predicts: the five pickable outcomes plus VOID. */
export type PaClass = Outcome | "VOID";
export const PA_CLASSES: readonly PaClass[] = ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN", "VOID"];

export type Hand = "L" | "R";

/** One completed plate appearance, normalized from any historical source. */
export interface PlateAppearance {
  gameDate: string; // YYYY-MM-DD (local game date)
  gamePk: number;
  atBatNumber: number;
  season: number;
  batterId: number;
  pitcherId: number;
  stand: Hand; // batter side for this PA (switch hitters resolved)
  pThrows: Hand;
  homeTeam: string; // park proxy
  awayTeam: string;
  inning: number;
  topBottom: "Top" | "Bot";
  outs: number; // outs when the PA started
  bases: number; // bitmask: 1 = runner on 1st, 2 = 2nd, 4 = 3rd
  eventCode: string;
  cls: PaClass;
  timesThroughOrder: number | null;
  // Statcast quality of contact (balls in play only)
  launchSpeed: number | null;
  launchAngle: number | null;
  xba: number | null;
  xslg: number | null;
  barrel: boolean;
}

/** Map an event code to a model class. HOLD never appears in history; treat it as VOID. */
export function classifyEvent(code: string): PaClass {
  const r = settleResultCode(code);
  return r.kind === "OUTCOME" ? r.outcome : "VOID";
}
