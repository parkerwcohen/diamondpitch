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

// ───────────────────────── Sport modules (Phase 9) ─────────────────────────
// What a new sport must provide to plug into Diamond Pitch. Everything else (picks, lock checks, the
// points ledger, leaderboards, competitions, social, admin) is shared and never changes per sport.
// `checkSportModule` below is the bar a sport must pass before any of its code ships.

/** The minimum every sport's market state carries. Sports add their own fields (batter, down and distance...). */
export interface MarketCore<Outcome extends string> {
  state: MarketState;
  outcome: Outcome | null;
  resultCode: string | null;
  /** Settlement version: 0 = never settled, 1 = first settlement, 2+ = corrections. */
  version: number;
  /** When picks closed, by the provider's clock. Picks saved after this are "late". */
  lockedProviderTs: string | null;
}

/** What the shared engine does in response to a transition. Same list for every sport. */
export type MarketEffect<Outcome extends string> =
  | { type: "LOCK"; providerTs: string }
  | { type: "REPRICE"; reason: string; voidExistingPicks: boolean }
  | { type: "SETTLE"; outcome: Outcome; resultCode: string; version: number }
  | { type: "VOID"; reason: string; resultCode: string | null; version: number }
  | { type: "CANCEL"; reason: string }
  | { type: "HOLD"; resultCode: string }
  | { type: "CORRECTION"; fromCode: string | null; toCode: string; version: number }
  | { type: "IGNORED"; reason: string };

export interface SportModule<Outcome extends string, State extends MarketCore<Outcome>, Event extends { type: string }> {
  sport: Sport<Outcome>;
  outcomeLabels: Record<Outcome, string>;
  /** Pure market state machine: no clock, no database. The worker applies the effects. */
  initialMarket(): State;
  transition(s: State, e: Event): { next: State; effects: MarketEffect<Outcome>[] };
  /** Provider result code → outcome, void or "wait for the official ruling". */
  settleResultCode(code: string): SettlementResult<Outcome>;
  /** Sample events and codes the conformance check drives the machine with. */
  samples: {
    open: Event;
    lock(providerTs: string): Event;
    result(resultCode: string, providerTs: string): Event;
    cancel: Event;
    /** One real provider code per outcome, and one that voids the market. */
    codes: { outcome: Record<Outcome, string>; void: string };
  };
}

/** Same pricing rule for every sport: multiplier = clamp(rewardFactor / p, min, max), points = round(base × multiplier). */
export interface PricingRule { rewardFactor: number; baseReward: number; minMultiplier: number; maxMultiplier: number }

export function priceOutcomes<Outcome extends string>(
  outcomes: readonly Outcome[],
  raw: Record<Outcome, number> & { VOID: number },
  rule: PricingRule,
): Omit<PriceSnapshot<Outcome>, "modelVersion" | "configVersion" | "inputsHash"> {
  const vals = [...outcomes.map((o) => raw[o]), raw.VOID];
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) throw new Error("probabilities must be finite and >= 0");
  const sum = vals.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 1e-6) throw new Error(`probabilities must sum to 1 (got ${sum})`);
  if (raw.VOID >= 1) throw new Error("VOID probability must be < 1");
  const nonVoid = 1 - raw.VOID;
  const probabilities = {} as Record<Outcome, number>, multipliers = {} as Record<Outcome, number>, points = {} as Record<Outcome, number>;
  for (const o of outcomes) {
    const p = raw[o] / nonVoid;
    probabilities[o] = p;
    const m = Math.min(rule.maxMultiplier, Math.max(rule.minMultiplier, rule.rewardFactor / Math.max(p, 1e-9)));
    multipliers[o] = Math.round(m * 100) / 100;
    points[o] = Math.round(rule.baseReward * m);
  }
  return { probabilities, voidProbability: raw.VOID, multipliers, points };
}

/**
 * Conformance check for a sport module. Returns the problems found (empty = passes). It checks the rules the
 * shared engine and ledger rely on: every outcome can be reached and settles exactly once; voids, holds,
 * cancels and duplicates behave; corrections bump the version and say so; nothing reopens.
 */
export function checkSportModule<O extends string, S extends MarketCore<O>, E extends { type: string }>(m: SportModule<O, S, E>): string[] {
  const problems: string[] = [];
  const fail = (msg: string) => problems.push(msg);
  const outs = m.sport.outcomes;
  const t0 = "2030-01-01T00:00:00Z", t1 = "2030-01-01T00:00:30Z", t2 = "2030-01-01T00:01:00Z";
  const run = (events: E[]) => {
    let s = m.initialMarket();
    const effects: MarketEffect<O>[][] = [];
    for (const e of events) { const r = m.transition(s, e); s = r.next; effects.push(r.effects); }
    return { s, effects };
  };
  const terminal = (fx: MarketEffect<O>[]) => fx.filter((f) => f.type === "SETTLE" || f.type === "VOID").length;

  if (!m.sport.id || !m.sport.marketName) fail("sport needs an id and a market name");
  if (outs.length < 2 || outs.length > 8) fail(`needs 2–8 outcomes to fit the pick screen (has ${outs.length})`);
  if (new Set(outs).size !== outs.length) fail("outcomes must be unique");
  for (const o of outs) {
    if (!/^[A-Z][A-Z_]*$/.test(o)) fail(`outcome ${o} must be UPPER_SNAKE (stored as text)`);
    if (!m.outcomeLabels[o]) fail(`outcome ${o} has no label`);
  }
  const init = m.initialMarket();
  if (init.state !== "UPCOMING" || init.version !== 0 || init.outcome !== null) fail("a new market must be UPCOMING, version 0, no outcome");

  // Every outcome: open → lock → result settles exactly once, version 1, with the lock time kept.
  for (const o of outs) {
    const code = m.samples.codes.outcome[o];
    const r = m.settleResultCode(code);
    if (r.kind !== "OUTCOME" || r.outcome !== o) { fail(`code ${code} should settle as ${o}`); continue; }
    const { s, effects } = run([m.samples.open, m.samples.lock(t0), m.samples.result(code, t1)]);
    if (s.state !== "SETTLED" || s.outcome !== o || s.version !== 1) fail(`${o}: expected SETTLED/${o}/v1, got ${s.state}/${s.outcome}/v${s.version}`);
    if (s.lockedProviderTs !== t0) fail(`${o}: lock time must be the provider's (${t0}), got ${s.lockedProviderTs}`);
    if (!effects[1]!.some((f) => f.type === "LOCK")) fail(`${o}: locking must emit LOCK`);
    if (terminal(effects.flat()) !== 1) fail(`${o}: must settle exactly once`);
    // Duplicate result: nothing changes.
    const dup = m.transition(s, m.samples.result(code, t2));
    if (dup.next.state !== s.state || dup.next.version !== s.version || terminal(dup.effects) !== 0) fail(`${o}: a duplicate result must be ignored`);
    // Late lock or a second open after settlement: ignored, never reopens.
    for (const e of [m.samples.open, m.samples.lock(t2)]) {
      const again = m.transition(s, e);
      if (again.next.state !== "SETTLED") fail(`${o}: a settled market must never reopen (${e.type})`);
    }
  }

  // Correction to a different outcome: CORRECTION + SETTLE at version 2.
  if (outs.length >= 2) {
    const [a, b] = [outs[0]!, outs[1]!];
    const { s } = run([m.samples.open, m.samples.lock(t0), m.samples.result(m.samples.codes.outcome[a], t1)]);
    const c = m.transition(s, m.samples.result(m.samples.codes.outcome[b], t2));
    if (c.next.outcome !== b || c.next.version !== 2) fail("a scoring correction must re-settle at version 2");
    if (!c.effects.some((f) => f.type === "CORRECTION")) fail("a scoring correction must emit CORRECTION");
    if (terminal(c.effects) !== 1) fail("a scoring correction must settle exactly once");
  }

  // Void code voids.
  const vr = m.settleResultCode(m.samples.codes.void);
  if (vr.kind !== "VOID") fail(`code ${m.samples.codes.void} should void`);
  const v = run([m.samples.open, m.samples.lock(t0), m.samples.result(m.samples.codes.void, t1)]);
  if (v.s.state !== "VOIDED" || v.s.outcome !== null) fail("a void result must leave the market VOIDED with no outcome");

  // Result without a lock event (out-of-order feed): locks at the result's time, then settles.
  const ooo = run([m.samples.open, m.samples.result(m.samples.codes.outcome[outs[0]!], t1)]);
  if (ooo.s.state !== "SETTLED" || ooo.s.lockedProviderTs !== t1) fail("a result with no lock event must lock at the result's time and settle");

  // Cancel: before lock → CANCELLED (picks refunded); after lock → VOIDED. Results after cancel are ignored.
  const c1 = run([m.samples.open, m.samples.cancel]);
  if (c1.s.state !== "CANCELLED") fail("cancel before lock must give CANCELLED");
  const late = m.transition(c1.s, m.samples.result(m.samples.codes.outcome[outs[0]!], t1));
  if (late.next.state !== "CANCELLED" || terminal(late.effects) !== 0) fail("a result after cancel must be ignored");
  const c2 = run([m.samples.open, m.samples.lock(t0), m.samples.cancel]);
  if (c2.s.state !== "VOIDED") fail("cancel after lock must give VOIDED");

  // Opening twice is ignored.
  const o2 = run([m.samples.open, m.samples.open]);
  if (o2.s.state !== "OPEN" || o2.effects[1]!.some((f) => f.type !== "IGNORED")) fail("a second open must be ignored");
  return problems;
}
