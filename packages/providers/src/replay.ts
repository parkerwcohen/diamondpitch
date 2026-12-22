import { feedToEvents, gameInfoFromFeed, type MlbFeed } from "./mlb-statsapi";
import type { FeedHealthUpdate, GameEvent, GameEventSource } from "./types";

export interface ReplayOptions {
  /** 1 = real time, 30 = thirty times faster. Infinity = no waiting (tests). */
  speed: number;
  /** Distinguishes several replays of the same game. */
  runId: string;
  /** Real milliseconds of pregame countdown before the first event. */
  pregameMs?: number;
  /** Cap any single real-time wait (e.g. long rain delays). */
  maxWaitMs?: number;
  /** Start from this at-bat (earlier events are skipped). */
  fromAtBat?: number;
  /**
   * Game-time ms after the previous at-bat's result at which the next at-bat opens (default 2000),
   * and ms before the leadoff batter's first pitch at which picks open (default 20000).
   * MLB stamps an at-bat's start only ~4 s before its first pitch; fans get the gap between plays.
   * Set to null to use the feed's own at-bat start times.
   */
  earlyOpen?: { afterPreviousMs: number; leadoffMs: number } | null;
  /** Simulate a provider outage: no events (and stale health) for durationMs after this at-bat starts. */
  outage?: { atAtBat: number; durationMs: number };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Today's date in US Eastern time (MLB's slate date). */
export function slateDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

/**
 * Replays a finished game as if it were live. Timestamps are re-based to "now" and
 * compressed by `speed`, so lock and late-pick checks behave exactly as in a live game.
 */
/** Move each AT_BAT_START earlier: just after the previous at-bat's result (leadoff: a fixed lead). Never later than the feed. */
export function openEarly(events: GameEvent[], opt: { afterPreviousMs: number; leadoffMs: number }): GameEvent[] {
  const resultTs = new Map<number, number>();
  for (const e of events) if (e.kind === "AT_BAT_RESULT" && !resultTs.has(e.atBatIndex)) resultTs.set(e.atBatIndex, Date.parse(e.providerTs));
  return events.map((e) => {
    if (e.kind !== "AT_BAT_START") return e;
    const own = Date.parse(e.providerTs);
    const prev = resultTs.get(e.atBatIndex - 1);
    const target = prev !== undefined ? prev + opt.afterPreviousMs : own - opt.leadoffMs;
    return target < own ? { ...e, providerTs: new Date(target).toISOString() } : e;
  });
}

export class ReplaySource implements GameEventSource {
  private stopped = false;
  readonly providerGameId: string;

  constructor(private feed: MlbFeed, private opts: ReplayOptions) {
    this.providerGameId = `replay-${feed.gamePk}-${opts.runId}`;
  }

  stop() { this.stopped = true; }

  async run(onEvent: (e: GameEvent) => Promise<void>, onHealth?: (h: FeedHealthUpdate) => Promise<void>) {
    const now = this.opts.now ?? Date.now;
    const sleep = this.opts.sleep ?? realSleep;
    const speed = this.opts.speed;
    const pid = this.providerGameId;
    const early = this.opts.earlyOpen === undefined ? { afterPreviousMs: 2000, leadoffMs: 20_000 } : this.opts.earlyOpen;
    const all = early ? openEarly(feedToEvents(this.feed), early) : feedToEvents(this.feed);
    const events = all
      .map((e, seq) => ({ e, seq }))
      .filter(({ e }) => !("atBatIndex" in e) || e.atBatIndex >= (this.opts.fromAtBat ?? 0))
      .sort((a, b) => Date.parse(a.e.providerTs) - Date.parse(b.e.providerTs) || a.seq - b.seq)
      .map(({ e }) => e);
    if (events.length === 0) return;

    const t0 = Date.parse(events[0]!.providerTs);
    const base = now() + (this.opts.pregameMs ?? 0);
    const retime = (ts: string) => new Date(base + (Date.parse(ts) - t0) / (Number.isFinite(speed) ? speed : 1e12)).toISOString();
    const rekey = (k: string) => `${pid}:${k}`;
    const waitUntil = async (iso: string) => {
      if (!Number.isFinite(speed)) return;
      let ms = Date.parse(iso) - now();
      if (this.opts.maxWaitMs !== undefined) ms = Math.min(ms, this.opts.maxWaitMs);
      if (ms > 0) await sleep(ms);
    };

    const info = gameInfoFromFeed(this.feed);
    const startIso = new Date(base).toISOString();
    await onEvent({
      ...info, idempotencyKey: rekey("info"), providerGameId: pid, providerTs: new Date(now()).toISOString(),
      scheduledStart: startIso, officialDate: slateDate(base), status: "pregame", detailedStatus: "Pre-Game",
      sourceGameId: String(this.feed.gamePk), statsAsOf: info.officialDate,
    });
    await waitUntil(startIso);
    if (this.stopped) return;
    await onEvent({ kind: "GAME_STATUS", idempotencyKey: rekey("status:live"), providerGameId: pid, providerTs: startIso, status: "live", detailedStatus: "In Progress" });

    let outageDone = false;
    for (const e of events) {
      if (this.stopped) return;
      const ts = retime(e.providerTs);
      await waitUntil(ts);
      if (this.stopped) return;
      if (!outageDone && this.opts.outage && e.kind === "AT_BAT_START" && e.atBatIndex === this.opts.outage.atAtBat) {
        outageDone = true;
        await onHealth?.({ providerGameId: pid, ok: false, stale: true, error: "simulated outage" });
        await sleep(this.opts.outage.durationMs);
        await onHealth?.({ providerGameId: pid, ok: true, stale: false });
      }
      await onEvent({ ...e, idempotencyKey: rekey(e.idempotencyKey), providerGameId: pid, providerTs: ts } as GameEvent);
    }
    const endIso = new Date(Math.max(now(), Date.parse(retime(events.at(-1)!.providerTs)))).toISOString();
    await onEvent({ kind: "GAME_STATUS", idempotencyKey: rekey("status:final"), providerGameId: pid, providerTs: endIso, status: "final", detailedStatus: "Final" });
  }
}
