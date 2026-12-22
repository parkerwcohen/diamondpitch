import type { SettlementResult } from "@dp/core";

/** The five outcomes a user can pick. */
export const OUTCOMES = ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_LABELS: Record<Outcome, string> = {
  STRIKEOUT: "Strikeout",
  WALK: "Walk",
  IN_PLAY_OUT: "In-Play Out",
  HIT: "Hit",
  HOME_RUN: "Home Run",
};

export function isOutcome(x: unknown): x is Outcome {
  return typeof x === "string" && (OUTCOMES as readonly string[]).includes(x);
}

type Rule =
  | { kind: "OUTCOME"; outcome: Outcome; note: string }
  | { kind: "VOID"; note: string }
  | { kind: "HOLD"; note: string };

/**
 * Settlement mapping: MLB Stats API `result.eventType` → outcome.
 * Verified against https://statsapi.mlb.com/api/v1/eventTypes on 2026-12-21.
 * Anything NOT in this table settles as VOID ("unknown_code") and is flagged.
 * Every key here has a unit test (see test/outcomes.test.ts).
 */
export const EVENT_CODE_RULES: Readonly<Record<string, Rule>> = {
  // STRIKEOUT — includes dropped third strike even if the batter reaches
  strikeout: { kind: "OUTCOME", outcome: "STRIKEOUT", note: "K swinging/called/dropped 3rd" },
  strike_out: { kind: "OUTCOME", outcome: "STRIKEOUT", note: "alias used by some feeds" },
  strikeout_double_play: { kind: "OUTCOME", outcome: "STRIKEOUT", note: "K + runner out" },
  strikeout_triple_play: { kind: "OUTCOME", outcome: "STRIKEOUT", note: "K + two runners out" },
  // WALK
  walk: { kind: "OUTCOME", outcome: "WALK", note: "BB" },
  intent_walk: { kind: "OUTCOME", outcome: "WALK", note: "IBB" },
  // HIT
  single: { kind: "OUTCOME", outcome: "HIT", note: "1B" },
  double: { kind: "OUTCOME", outcome: "HIT", note: "2B" },
  triple: { kind: "OUTCOME", outcome: "HIT", note: "3B" },
  // HOME RUN
  home_run: { kind: "OUTCOME", outcome: "HOME_RUN", note: "HR incl. inside-the-park" },
  // IN-PLAY OUT
  field_out: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "groundout/flyout/lineout/pop out" },
  double_play: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "DP" },
  grounded_into_double_play: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "GIDP" },
  triple_play: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "TP" },
  grounded_into_triple_play: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "GITP" },
  // Decision 2026-12-21 (owner approved): an out recorded on a ball in play counts as IN-PLAY OUT
  force_out: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "force out (approved rule)" },
  fielders_choice_out: { kind: "OUTCOME", outcome: "IN_PLAY_OUT", note: "FC with an out (approved rule)" },
  // HOLD — official scorer has not ruled yet
  os_ruling_pending_primary: { kind: "HOLD", note: "scorer ruling pending" },
  os_ruling_pending_prior: { kind: "HOLD", note: "scorer ruling pending" },
  // VOID — non-standard plate appearance results
  hit_by_pitch: { kind: "VOID", note: "HBP" },
  field_error: { kind: "VOID", note: "reached on error" },
  fielders_choice: { kind: "VOID", note: "FC, no out" },
  catcher_interf: { kind: "VOID", note: "catcher's interference" },
  batter_interference: { kind: "VOID", note: "batter interference" },
  fan_interference: { kind: "VOID", note: "fan interference" },
  sac_fly: { kind: "VOID", note: "SF" },
  sac_fly_double_play: { kind: "VOID", note: "SF + DP" },
  sac_bunt: { kind: "VOID", note: "SH" },
  sac_bunt_double_play: { kind: "VOID", note: "SH + DP" },
  // VOID — the plate appearance was cut short by a baserunning out (e.g. inning ends on CS)
  caught_stealing: { kind: "VOID", note: "PA ended by CS" },
  caught_stealing_2b: { kind: "VOID", note: "PA ended by CS" },
  caught_stealing_3b: { kind: "VOID", note: "PA ended by CS" },
  caught_stealing_home: { kind: "VOID", note: "PA ended by CS" },
  pickoff_1b: { kind: "VOID", note: "PA ended by pickoff" },
  pickoff_2b: { kind: "VOID", note: "PA ended by pickoff" },
  pickoff_3b: { kind: "VOID", note: "PA ended by pickoff" },
  pickoff_caught_stealing_2b: { kind: "VOID", note: "PA ended by pickoff CS" },
  pickoff_caught_stealing_3b: { kind: "VOID", note: "PA ended by pickoff CS" },
  pickoff_caught_stealing_home: { kind: "VOID", note: "PA ended by pickoff CS" },
  cs_double_play: { kind: "VOID", note: "PA ended by CS DP" },
  runner_double_play: { kind: "VOID", note: "PA ended by runner DP" },
  other_out: { kind: "VOID", note: "PA ended by runner out" },
  runner_interference: { kind: "VOID", note: "PA ended by runner interference" },
  // Statcast-only code: the PA was cut short (e.g. game ended on a baserunning play)
  truncated_pa: { kind: "VOID", note: "PA truncated (Statcast code)" },
};

/**
 * Event codes that happen DURING a plate appearance and never end it.
 * The ingestion layer ignores these for settlement.
 */
export const NON_TERMINAL_CODES: ReadonlySet<string> = new Set([
  "pitcher_step_off", "mound_visit", "batter_timeout", "no_pitch", "forced_balk", "balk",
  "wild_pitch", "passed_ball", "stolen_base", "stolen_base_2b", "stolen_base_3b",
  "stolen_base_home", "defensive_indiff", "runner_placed", "pitching_substitution",
  "offensive_substitution", "defensive_substitution", "defensive_switch", "pitcher_switch",
  "umpire_substitution", "injury", "ejection", "game_advisory", "at_bat_start", "error",
  "pickoff_error_1b", "pickoff_error_2b", "pickoff_error_3b", "other_advance",
  "fielder_interference", "batter_turn",
]);

/** Map a provider result code to a settlement. Pure and total: never throws. */
export function settleResultCode(code: string): SettlementResult<Outcome> {
  const rule = EVENT_CODE_RULES[code];
  if (!rule) return { kind: "VOID", reason: "unknown_code", resultCode: code };
  if (rule.kind === "OUTCOME") return { kind: "OUTCOME", outcome: rule.outcome, resultCode: code };
  if (rule.kind === "HOLD") return { kind: "HOLD", reason: "scorer_ruling_pending", resultCode: code };
  return { kind: "VOID", reason: code, resultCode: code };
}

export function isKnownCode(code: string): boolean {
  return code in EVENT_CODE_RULES || NON_TERMINAL_CODES.has(code);
}
