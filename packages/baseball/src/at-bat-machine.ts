import type { MarketState } from "@dp/core";
import { settleResultCode, type Outcome } from "./outcomes.js";

/**
 * The at-bat state machine. Pure: (state, event) -> (new state, effects).
 * The worker applies the effects to the database; tests drive it directly.
 *
 *   UPCOMING ──OPEN──▶ OPEN ──FIRST_PITCH / IBB / RESULT──▶ LOCKED ──RESULT──▶ SETTLED | VOIDED
 *                        │                                    │
 *                        └──CANCEL──▶ CANCELLED                └──CANCEL──▶ VOIDED
 *   SETTLED/VOIDED ──RESULT(different code)──▶ correction (version + 1)
 */

export interface AtBatState {
  state: MarketState;
  batterId: string | null;
  lockedProviderTs: string | null;
  resultCode: string | null;
  outcome: Outcome | null;
  /** Set once a pinch hitter replaces the batter after lock: the at-bat will void. */
  pendingVoidReason: string | null;
  /** Waiting on an official scorer ruling. */
  onHold: boolean;
  /** Settlement version: 0 = never settled, 1 = first settlement, 2+ = corrections. */
  version: number;
}

export const initialAtBat = (batterId: string | null = null): AtBatState => ({
  state: "UPCOMING",
  batterId,
  lockedProviderTs: null,
  resultCode: null,
  outcome: null,
  pendingVoidReason: null,
  onHold: false,
  version: 0,
});

export type AtBatEvent =
  | { type: "OPEN"; batterId: string }
  | { type: "BATTER_CHANGED"; batterId: string }
  /** Pitching change. Before lock: new picks get new odds; existing picks keep their frozen snapshot. */
  | { type: "PITCHER_CHANGED"; pitcherId: string }
  /** A pitch, or a pitch-clock violation that changes the count. */
  | { type: "FIRST_PITCH"; providerTs: string }
  | { type: "IBB_SIGNALED"; providerTs: string }
  | { type: "RESULT"; resultCode: string; providerTs: string }
  | { type: "CANCEL"; reason: string };

export type AtBatEffect =
  | { type: "LOCK"; providerTs: string }
  | { type: "REPRICE"; reason: "batter_changed" | "pitcher_changed"; voidExistingPicks: boolean }
  | { type: "SETTLE"; outcome: Outcome; resultCode: string; version: number }
  | { type: "VOID"; reason: string; resultCode: string | null; version: number }
  | { type: "CANCEL"; reason: string }
  | { type: "HOLD"; resultCode: string }
  | { type: "CORRECTION"; fromCode: string | null; toCode: string; version: number }
  | { type: "IGNORED"; reason: string };

export interface Transition {
  next: AtBatState;
  effects: AtBatEffect[];
}

const ignored = (s: AtBatState, reason: string): Transition => ({
  next: s,
  effects: [{ type: "IGNORED", reason }],
});

function lock(s: AtBatState, providerTs: string): Transition {
  return {
    next: { ...s, state: "LOCKED", lockedProviderTs: providerTs },
    effects: [{ type: "LOCK", providerTs }],
  };
}

/** Grade a result for an at-bat that is LOCKED (or being corrected). */
function grade(s: AtBatState, resultCode: string, isCorrection: boolean): Transition {
  const r = settleResultCode(resultCode);
  if (r.kind === "HOLD") {
    return { next: { ...s, state: "LOCKED", onHold: true, resultCode }, effects: [{ type: "HOLD", resultCode }] };
  }
  const version = s.version + 1;
  const effects: AtBatEffect[] = [];
  if (isCorrection) effects.push({ type: "CORRECTION", fromCode: s.resultCode, toCode: resultCode, version });

  if (s.pendingVoidReason || r.kind === "VOID") {
    const reason = s.pendingVoidReason ?? (r.kind === "VOID" ? r.reason : "void");
    effects.push({ type: "VOID", reason, resultCode, version });
    return {
      next: { ...s, state: "VOIDED", resultCode, outcome: null, onHold: false, version },
      effects,
    };
  }
  effects.push({ type: "SETTLE", outcome: r.outcome, resultCode, version });
  return {
    next: { ...s, state: "SETTLED", resultCode, outcome: r.outcome, onHold: false, version },
    effects,
  };
}

export function transition(s: AtBatState, e: AtBatEvent): Transition {
  switch (e.type) {
    case "OPEN":
      if (s.state !== "UPCOMING") return ignored(s, `open_in_${s.state}`);
      return { next: { ...s, state: "OPEN", batterId: e.batterId }, effects: [] };

    case "BATTER_CHANGED":
      if (e.batterId === s.batterId) return ignored(s, "same_batter");
      if (s.state === "UPCOMING") return { next: { ...s, batterId: e.batterId }, effects: [] };
      if (s.state === "OPEN") {
        // Before the first pitch: re-price for the new batter; existing picks are voided.
        return { next: { ...s, batterId: e.batterId }, effects: [{ type: "REPRICE", reason: "batter_changed", voidExistingPicks: true }] };
      }
      if (s.state === "LOCKED") {
        // Pinch hitter mid-at-bat: the at-bat voids when it ends.
        return { next: { ...s, batterId: e.batterId, pendingVoidReason: "pinch_hitter" }, effects: [] };
      }
      return ignored(s, `batter_change_in_${s.state}`);

    case "PITCHER_CHANGED":
      if (s.state === "OPEN") {
        return { next: s, effects: [{ type: "REPRICE", reason: "pitcher_changed", voidExistingPicks: false }] };
      }
      return ignored(s, `pitcher_change_in_${s.state}`);

    case "FIRST_PITCH":
    case "IBB_SIGNALED":
      if (s.state === "OPEN" || s.state === "UPCOMING") return lock(s, e.providerTs);
      return ignored(s, `lock_in_${s.state}`); // duplicate / late pitch event

    case "RESULT": {
      if (s.state === "CANCELLED") return ignored(s, "result_after_cancel");
      if (s.state === "OPEN" || s.state === "UPCOMING") {
        // Result arrived before (or without) a pitch event, e.g. automatic IBB or out-of-order delivery.
        const locked = lock(s, e.providerTs);
        const graded = grade(locked.next, e.resultCode, false);
        return { next: graded.next, effects: [...locked.effects, ...graded.effects] };
      }
      if (s.state === "LOCKED") return grade(s, e.resultCode, false);
      // SETTLED or VOIDED
      if (e.resultCode === s.resultCode) return ignored(s, "duplicate_result");
      const r = settleResultCode(e.resultCode);
      if (r.kind === "HOLD") return ignored(s, "hold_after_settle");
      // Same outcome under a different code (e.g. single -> double): bookkeeping only, no re-grade.
      const sameOutcome =
        (r.kind === "OUTCOME" && s.state === "SETTLED" && r.outcome === s.outcome) ||
        (r.kind === "VOID" && s.state === "VOIDED");
      if (sameOutcome) return { next: { ...s, resultCode: e.resultCode }, effects: [{ type: "IGNORED", reason: "code_changed_same_outcome" }] };
      return grade(s, e.resultCode, true);
    }

    case "CANCEL":
      if (s.state === "UPCOMING" || s.state === "OPEN") {
        return { next: { ...s, state: "CANCELLED" }, effects: [{ type: "CANCEL", reason: e.reason }] };
      }
      if (s.state === "LOCKED") {
        const version = s.version + 1;
        return {
          next: { ...s, state: "VOIDED", version },
          effects: [{ type: "VOID", reason: e.reason, resultCode: null, version }],
        };
      }
      return ignored(s, `cancel_in_${s.state}`);
  }
}
