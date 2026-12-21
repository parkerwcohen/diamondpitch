/**
 * Sport-agnostic contracts. Baseball ("Next At-Bat") implements these today;
 * NFL ("Next Play") and NBA ("Next Possession") can implement them later
 * without touching ingestion, the ledger or the UI shell.
 */

/** Lifecycle of one prediction market (one at-bat, one play, one possession). */
export type MarketState =
  | "UPCOMING"
  | "OPEN"
  | "LOCKED"
  | "SETTLED"
  | "VOIDED"
  | "CANCELLED";

export interface Sport<Outcome extends string> {
  id: string; // "mlb"
  marketName: string; // "Next At-Bat"
  outcomes: readonly Outcome[];
}

/** A normalized provider event. Every adapter must produce these. */
export interface ProviderEvent {
  /** Unique per real-world occurrence; used to drop duplicates. */
  idempotencyKey: string;
  providerGameId: string;
  /** When it happened, per the provider's clock (ISO 8601). */
  providerTs: string;
  kind: string;
}

/** A market's probabilities, frozen at open. */
export interface PriceSnapshot<Outcome extends string> {
  probabilities: Record<Outcome, number>; // sums to 1 across shown outcomes
  voidProbability: number; // shown in the info panel only
  multipliers: Record<Outcome, number>;
  points: Record<Outcome, number>;
  modelVersion: string;
  configVersion: string;
  inputsHash: string;
}

export type SettlementResult<Outcome extends string> =
  | { kind: "OUTCOME"; outcome: Outcome; resultCode: string }
  | { kind: "VOID"; reason: string; resultCode: string }
  | { kind: "HOLD"; reason: string; resultCode: string };

export interface PredictionMarket<Outcome extends string> {
  id: string;
  state: MarketState;
  settle(resultCode: string): SettlementResult<Outcome>;
}
