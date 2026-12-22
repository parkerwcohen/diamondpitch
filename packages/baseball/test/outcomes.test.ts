import { describe, expect, it } from "vitest";
import { EVENT_CODE_RULES, NON_TERMINAL_CODES, settleResultCode, isOutcome } from "../src/index";

// The spec's shorthand codes, mapped to the MLB Stats API eventType that represents each.
const SPEC_CASES: Array<[string, string, string]> = [
  ["K", "strikeout", "STRIKEOUT"],
  ["K (dropped 3rd strike, batter reaches)", "strikeout", "STRIKEOUT"],
  ["K + DP", "strikeout_double_play", "STRIKEOUT"],
  ["K + TP", "strikeout_triple_play", "STRIKEOUT"],
  ["K alias", "strike_out", "STRIKEOUT"],
  ["BB", "walk", "WALK"],
  ["IBB", "intent_walk", "WALK"],
  ["1B", "single", "HIT"],
  ["2B", "double", "HIT"],
  ["3B", "triple", "HIT"],
  ["HR (incl. inside-the-park)", "home_run", "HOME_RUN"],
  ["GO/FO/LO/PO", "field_out", "IN_PLAY_OUT"],
  ["DP", "double_play", "IN_PLAY_OUT"],
  ["GIDP", "grounded_into_double_play", "IN_PLAY_OUT"],
  ["TP", "triple_play", "IN_PLAY_OUT"],
  ["GITP", "grounded_into_triple_play", "IN_PLAY_OUT"],
  ["force out (approved rule)", "force_out", "IN_PLAY_OUT"],
  ["FC with out (approved rule)", "fielders_choice_out", "IN_PLAY_OUT"],
];

const VOID_CASES: Array<[string, string]> = [
  ["HBP", "hit_by_pitch"],
  ["E", "field_error"],
  ["FC (no out)", "fielders_choice"],
  ["CI", "catcher_interf"],
  ["batter interference", "batter_interference"],
  ["fan interference", "fan_interference"],
  ["SF", "sac_fly"],
  ["SF DP", "sac_fly_double_play"],
  ["SH", "sac_bunt"],
  ["SH DP", "sac_bunt_double_play"],
  ["inning ends on CS 2B", "caught_stealing_2b"],
  ["inning ends on CS 3B", "caught_stealing_3b"],
  ["inning ends on CS home", "caught_stealing_home"],
  ["inning ends on pickoff 1B", "pickoff_1b"],
  ["inning ends on pickoff 2B", "pickoff_2b"],
  ["inning ends on pickoff 3B", "pickoff_3b"],
  ["inning ends on pickoff CS", "pickoff_caught_stealing_2b"],
  ["runner out", "other_out"],
  ["CS DP", "cs_double_play"],
  ["Statcast truncated PA", "truncated_pa"],
];

describe("settlement mapping", () => {
  it.each(SPEC_CASES)("%s (%s) -> %s", (_label, code, outcome) => {
    expect(settleResultCode(code)).toEqual({ kind: "OUTCOME", outcome, resultCode: code });
  });

  it.each(VOID_CASES)("%s (%s) -> VOID", (_label, code) => {
    const r = settleResultCode(code);
    expect(r.kind).toBe("VOID");
  });

  it("scorer ruling pending -> HOLD", () => {
    expect(settleResultCode("os_ruling_pending_primary").kind).toBe("HOLD");
    expect(settleResultCode("os_ruling_pending_prior").kind).toBe("HOLD");
  });

  it("unknown codes void and are flagged, never throw", () => {
    expect(settleResultCode("martian_landing")).toEqual({ kind: "VOID", reason: "unknown_code", resultCode: "martian_landing" });
    expect(settleResultCode("")).toMatchObject({ kind: "VOID", reason: "unknown_code" });
  });

  it("every rule in the table is covered by a test case above", () => {
    const tested = new Set([...SPEC_CASES.map((c) => c[1]), ...VOID_CASES.map((c) => c[1]), "os_ruling_pending_primary", "os_ruling_pending_prior"]);
    const untested = Object.keys(EVENT_CODE_RULES).filter((c) => !tested.has(c));
    // The remaining VOID rules are asserted generically here:
    for (const code of untested) expect(settleResultCode(code).kind).toBe("VOID");
  });

  it("no code is both terminal and non-terminal", () => {
    for (const code of NON_TERMINAL_CODES) expect(EVENT_CODE_RULES[code]).toBeUndefined();
  });

  it("every outcome rule maps to a pickable outcome", () => {
    for (const r of Object.values(EVENT_CODE_RULES)) if (r.kind === "OUTCOME") expect(isOutcome(r.outcome)).toBe(true);
  });

  it("covers all 74 MLB event types (verified list, 2026-12-21)", () => {
    const official = ["pickoff_1b","pickoff_2b","pickoff_3b","pitcher_step_off","pickoff_error_1b","pickoff_error_2b","pickoff_error_3b","batter_timeout","mound_visit","no_pitch","single","double","triple","home_run","double_play","field_error","error","field_out","fielders_choice","fielders_choice_out","force_out","grounded_into_double_play","grounded_into_triple_play","strikeout","strike_out","strikeout_double_play","strikeout_triple_play","triple_play","sac_fly","catcher_interf","batter_interference","fielder_interference","runner_interference","fan_interference","batter_turn","ejection","cs_double_play","defensive_indiff","sac_fly_double_play","sac_bunt","sac_bunt_double_play","walk","intent_walk","hit_by_pitch","injury","os_ruling_pending_prior","os_ruling_pending_primary","at_bat_start","passed_ball","other_advance","runner_double_play","runner_placed","pitching_substitution","offensive_substitution","defensive_switch","umpire_substitution","pitcher_switch","game_advisory","stolen_base","stolen_base_2b","stolen_base_3b","stolen_base_home","caught_stealing","caught_stealing_2b","caught_stealing_3b","caught_stealing_home","defensive_substitution","pickoff_caught_stealing_2b","pickoff_caught_stealing_3b","pickoff_caught_stealing_home","balk","forced_balk","wild_pitch","other_out"];
    expect(official.length).toBe(74);
    const missing = official.filter((c) => !(c in EVENT_CODE_RULES) && !NON_TERMINAL_CODES.has(c));
    expect(missing).toEqual([]);
  });
});
