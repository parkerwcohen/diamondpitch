import type { Outcome } from "./outcomes.js";

/** What the at-bat settled as, from the grader's point of view. */
export type FinalResult = { kind: "OUTCOME"; outcome: Outcome } | { kind: "VOID"; reason: string };

export interface GradablePrediction {
  id: string;
  outcome: Outcome;
  /** Points this pick is worth if correct, read from its frozen odds snapshot. */
  pointsIfCorrect: number;
  /** Server time of the user's last change to the pick (ISO). */
  updatedAt: string;
}

export type PredictionStatus = "won" | "lost" | "void" | "late";

export interface Grade {
  predictionId: string;
  status: PredictionStatus;
  /** Points the user is entitled to under this settlement. */
  entitled: number;
}

/**
 * A pick last changed after the real first pitch (per the provider's timestamp)
 * is LATE: it gets nothing. graceMs absorbs small clock skew between the provider and us.
 */
export function isLate(updatedAt: string, lockedProviderTs: string | null, graceMs: number): boolean {
  if (!lockedProviderTs) return false;
  return Date.parse(updatedAt) > Date.parse(lockedProviderTs) + graceMs;
}

export function gradePrediction(
  p: GradablePrediction,
  result: FinalResult,
  lockedProviderTs: string | null,
  graceMs: number,
): Grade {
  if (result.kind === "VOID") return { predictionId: p.id, status: "void", entitled: 0 };
  if (isLate(p.updatedAt, lockedProviderTs, graceMs)) return { predictionId: p.id, status: "late", entitled: 0 };
  if (p.outcome === result.outcome) return { predictionId: p.id, status: "won", entitled: p.pointsIfCorrect };
  return { predictionId: p.id, status: "lost", entitled: 0 };
}

export type LedgerKind = "award" | "reversal" | "adjustment";
export interface LedgerEntry {
  predictionId: string;
  kind: LedgerKind;
  points: number;
}

/**
 * The ledger is append-only. Given what a prediction has already been paid (sum of its
 * existing entries) and what it is now entitled to, return the rows to append.
 *  - first settlement: one "award" row (only if > 0)
 *  - correction: "reversal" of everything paid so far, then an "adjustment" with the new amount
 * Re-running with the same inputs after the rows are written yields [] (idempotent by construction).
 */
export function ledgerEntriesFor(
  predictionId: string,
  alreadyPaid: number,
  entitled: number,
  isCorrection: boolean,
): LedgerEntry[] {
  if (alreadyPaid === entitled) return [];
  if (!isCorrection) {
    return entitled > 0 ? [{ predictionId, kind: "award", points: entitled - alreadyPaid }] : [];
  }
  const rows: LedgerEntry[] = [];
  if (alreadyPaid !== 0) rows.push({ predictionId, kind: "reversal", points: -alreadyPaid });
  if (entitled !== 0) rows.push({ predictionId, kind: "adjustment", points: entitled });
  return rows;
}
