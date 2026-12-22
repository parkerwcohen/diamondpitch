import { dueUpAtBat, feedToEvents, fetchFeed, gameInfoFromFeed, mapStatus, type MlbFeed } from "./mlb-statsapi";
import type { AtBatStartEvent, FeedHealthUpdate, GameEvent, GameEventSource } from "./types";

export interface LiveOptions {
  pollMs?: number;
  /** No successful poll for this long => stale => predictions paused. */
  staleAfterMs?: number;
  fetcher?: (gamePk: string) => Promise<MlbFeed>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Polls the MLB live feed. Each poll re-derives all events from the full feed and
 * forwards only new ones (by idempotency key), so duplicates and re-sent plays are
 * harmless and scoring changes surface as new result events.
 */
export class MlbLiveSource implements GameEventSource {
  private stopped = false;
  private seen = new Set<string>();
  private lastStatusKey = "";
  /** Last result code forwarded per at-bat, so a scoring change that flips back still gets through. */
  private lastResult = new Map<number, string>();
  private rev = 0;
  /** At-bats opened early from the due-up batter, and who we said was batting / pitching. */
  private announced = new Map<number, { batter: string; pitcher: string; changes: number }>();
  constructor(private gamePk: string, private opts: LiveOptions = {}) {}
  stop() { this.stopped = true; }

  /** Batter/pitcher changes between what we announced for an early-opened at-bat and what the feed says now. */
  private reconcile(e: AtBatStartEvent): GameEvent[] {
    const a = this.announced.get(e.atBatIndex);
    if (!a) return [];
    const out: GameEvent[] = [];
    const base = { providerGameId: e.providerGameId, providerTs: e.providerTs, atBatIndex: e.atBatIndex };
    if (e.pitcher.providerId !== a.pitcher) {
      out.push({ ...base, kind: "PITCHER_CHANGE", idempotencyKey: `${e.idempotencyKey}:due-pc:${++a.changes}`, pitcher: e.pitcher });
      a.pitcher = e.pitcher.providerId;
    }
    if (e.batter.providerId !== a.batter) {
      out.push({ ...base, kind: "BATTER_CHANGE", idempotencyKey: `${e.idempotencyKey}:due-ph:${++a.changes}`, batter: e.batter });
      a.batter = e.batter.providerId;
    }
    return out;
  }

  async run(onEvent: (e: GameEvent) => Promise<void>, onHealth?: (h: FeedHealthUpdate) => Promise<void>) {
    const now = this.opts.now ?? Date.now;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const fetcher = this.opts.fetcher ?? fetchFeed;
    const pollMs = this.opts.pollMs ?? 4000;
    const staleAfter = this.opts.staleAfterMs ?? 30_000;
    let lastSuccess = now();
    let wasStale = false;

    while (!this.stopped) {
      try {
        const feed = await fetcher(this.gamePk);
        lastSuccess = now();
        const pk = String(feed.gamePk);
        const fresh: GameEvent[] = [];
        const info = gameInfoFromFeed(feed);
        if (!this.seen.has(info.idempotencyKey)) { this.seen.add(info.idempotencyKey); fresh.push(info); }
        const status = mapStatus(feed.gameData.status);
        const statusKey = `${status}:${feed.gameData.status.detailedState}`;
        if (statusKey !== this.lastStatusKey) {
          this.lastStatusKey = statusKey;
          const ts = new Date(now()).toISOString();
          fresh.push({ kind: "GAME_STATUS", idempotencyKey: `${pk}:status:${statusKey}:${ts}`, providerGameId: pk, providerTs: ts, status, detailedStatus: feed.gameData.status.detailedState });
        }
        for (const raw of feedToEvents(feed)) {
          let e = raw;
          if (e.kind === "AT_BAT_START" && this.announced.has(e.atBatIndex)) {
            // The real at-bat appeared: correct anything that changed since we opened it early.
            fresh.push(...this.reconcile(e));
            this.announced.delete(e.atBatIndex);
          }
          if (e.kind === "AT_BAT_RESULT") {
            if (this.lastResult.get(e.atBatIndex) === e.resultCode) continue;
            if (this.seen.has(e.idempotencyKey)) e = { ...e, idempotencyKey: `${e.idempotencyKey}:rev${++this.rev}` };
            this.lastResult.set(e.atBatIndex, e.resultCode);
          } else if (this.seen.has(e.idempotencyKey)) continue;
          this.seen.add(e.idempotencyKey);
          fresh.push(e);
        }
        // Open the next at-bat as soon as the previous play ends (MLB's own entry comes ~4 s before the first pitch).
        const due = dueUpAtBat(feed, new Date(now()).toISOString());
        if (due) {
          if (!this.seen.has(due.idempotencyKey)) {
            this.seen.add(due.idempotencyKey);
            this.announced.set(due.atBatIndex, { batter: due.batter.providerId, pitcher: due.pitcher.providerId, changes: 0 });
            fresh.push(due);
          } else if (this.announced.has(due.atBatIndex)) {
            fresh.push(...this.reconcile(due)); // pinch hitter or new pitcher announced during the break
          }
        }
        fresh.sort((a, b) => Date.parse(a.providerTs) - Date.parse(b.providerTs));
        for (const e of fresh) await onEvent(e);
        const newest = fresh.at(-1);
        await onHealth?.({ providerGameId: pk, ok: true, stale: false, lagMs: newest ? now() - Date.parse(newest.providerTs) : undefined });
        wasStale = false;
        if (status === "final" || status === "postponed" || status === "cancelled") return;
      } catch (err) {
        const stale = now() - lastSuccess > staleAfter;
        if (stale || !wasStale) await onHealth?.({ providerGameId: this.gamePk, ok: false, stale, error: String(err) });
        wasStale = stale;
      }
      await sleep(pollMs);
    }
  }
}
