import { OUTCOMES, type Outcome } from "./outcomes";
import type { PredictionStatus } from "./grading";

/** A pick after grading, in the order it was first graded. */
export interface GradedPick {
  status: PredictionStatus;
  outcome: Outcome;
}

export interface OutcomeRecord {
  picks: number; // won + lost
  correct: number;
}

/**
 * A fan's running record. Points are NOT here: they come only from the ledger.
 *  - accuracy counts won + lost; void and late picks are neither right nor wrong
 *  - a streak is consecutive correct picks; a miss resets it; void and late leave it alone
 */
export interface PickStats {
  graded: number; // won + lost
  correct: number;
  voids: number;
  lates: number;
  currentStreak: number;
  longestStreak: number;
  byOutcome: Record<Outcome, OutcomeRecord>;
}

export function emptyStats(): PickStats {
  const byOutcome = {} as Record<Outcome, OutcomeRecord>;
  for (const o of OUTCOMES) byOutcome[o] = { picks: 0, correct: 0 };
  return { graded: 0, correct: 0, voids: 0, lates: 0, currentStreak: 0, longestStreak: 0, byOutcome };
}

/** Pure, incremental step. The worker applies it at settlement; the full recompute folds it. */
export function applyPick(s: PickStats, p: GradedPick): PickStats {
  const next: PickStats = { ...s, byOutcome: { ...s.byOutcome, [p.outcome]: { ...s.byOutcome[p.outcome] } } };
  const rec = next.byOutcome[p.outcome];
  switch (p.status) {
    case "won":
      next.graded++;
      next.correct++;
      rec.picks++;
      rec.correct++;
      next.currentStreak++;
      next.longestStreak = Math.max(next.longestStreak, next.currentStreak);
      break;
    case "lost":
      next.graded++;
      rec.picks++;
      next.currentStreak = 0;
      break;
    case "void":
      next.voids++;
      break;
    case "late":
      next.lates++;
      break;
  }
  return next;
}

export function computeStats(picks: Iterable<GradedPick>): PickStats {
  let s = emptyStats();
  for (const p of picks) s = applyPick(s, p);
  return s;
}

/** Below this many graded picks we say "not enough data" instead of a misleading percentage. */
export const MIN_ACCURACY_SAMPLE = 20;
export const MIN_OUTCOME_SAMPLE = 10;

/** Accuracy as a fraction, or null when the sample is too small to mean anything. */
export function accuracy(correct: number, picks: number, min = MIN_ACCURACY_SAMPLE): number | null {
  return picks >= min && picks > 0 ? correct / picks : null;
}

/** Normalize stats read back from storage (missing outcome keys, numeric strings). */
export function normalizeStats(raw: Partial<PickStats> | null | undefined): PickStats {
  const base = emptyStats();
  if (!raw) return base;
  const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;
  const byOutcome = { ...base.byOutcome };
  for (const o of OUTCOMES) {
    const r = raw.byOutcome?.[o];
    if (r) byOutcome[o] = { picks: n(r.picks), correct: n(r.correct) };
  }
  return {
    graded: n(raw.graded), correct: n(raw.correct), voids: n(raw.voids), lates: n(raw.lates),
    currentStreak: n(raw.currentStreak), longestStreak: n(raw.longestStreak), byOutcome,
  };
}
