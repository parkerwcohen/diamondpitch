import type pg from "pg";
import type { GameEvent, GameEventSource, ScheduledGame } from "@dp/providers";
import type { GameEngine } from "./engine";
import { processAdminCommands } from "./admin";
import { finalizeCompetitions } from "./competitions";
import { sendPendingPush, type PushSender } from "./push";

/** Start following a game this long before first pitch (lineups and the first batter appear early). */
export const LEAD_MS = 45 * 60_000;
const DONE = new Set(["final", "cancelled", "postponed"]);

/** Which games to start following now: due soon or already going, not finished, not already followed. */
export function gamesToFollow(games: ScheduledGame[], following: Set<string>, now: number): ScheduledGame[] {
  return games.filter((g) => !following.has(g.providerGameId) && !DONE.has(g.status) && Date.parse(g.scheduledStart) - LEAD_MS <= now);
}

/** The slate date in Eastern time (MLB's "official date" rolls over at midnight ET, close enough for scheduling). */
export const slateDate = (now: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));

export interface ServeDeps {
  pool: pg.Pool;
  engine: GameEngine;
  fetchSchedule: (date: string) => Promise<ScheduledGame[]>;
  sourceFor: (providerGameId: string) => GameEventSource;
  push?: PushSender;
  log?: (msg: string) => void;
  now?: () => number;
}

/**
 * The production worker: one process follows every game of the day, sends push notifications,
 * carries out admin voids and freezes competitions. Each game's feed runs independently; one failing
 * feed never stops the others (it is retried on the next schedule pass).
 */
export class Supervisor {
  private following = new Map<string, GameEventSource>();
  private stopped = false;
  private lastCompetitions = 0;
  constructor(private d: ServeDeps) {}
  private log(m: string) { (this.d.log ?? console.log)(`[serve] ${m}`); }
  private now() { return (this.d.now ?? Date.now)(); }
  get followingIds() { return [...this.following.keys()]; }

  /** One schedule pass: import today's (and yesterday's, for late games) slate and start due games. */
  async schedulePass(): Promise<void> {
    const now = this.now();
    const dates = [...new Set([slateDate(now - 6 * 3600_000), slateDate(now)])];
    for (const date of dates) {
      let games: ScheduledGame[];
      try { games = await this.d.fetchSchedule(date); } catch (err) { this.log(`schedule ${date} failed: ${(err as Error).message}`); continue; }
      for (const g of games) await this.d.engine.upsertScheduledGame(g);
      for (const g of gamesToFollow(games, new Set(this.following.keys()), now)) this.follow(g.providerGameId);
    }
  }

  private follow(pid: string) {
    const source = this.d.sourceFor(pid);
    this.following.set(pid, source);
    this.log(`following ${pid}`);
    source.run(
      async (e: GameEvent) => { await this.d.engine.handle(e); },
      async (h) => { await this.d.engine.setFeedHealth(h); },
    ).then(() => this.log(`finished ${pid}`), (err) => this.log(`feed ${pid} stopped: ${(err as Error).message}`))
      .finally(() => this.following.delete(pid));
  }

  /** Quick jobs: push, admin voids, and (every 15 minutes) competitions. */
  async jobsPass(): Promise<void> {
    if (this.d.push) {
      const r = await sendPendingPush(this.d.pool, this.d.push);
      if (r.sent + r.failed + r.gone) this.log(`push: ${r.sent} sent, ${r.gone} gone, ${r.failed} failed`);
    }
    await this.d.engine.drainRetention(); // safety net: anything queued before a restart
    const a = await processAdminCommands(this.d.pool, this.d.engine);
    if (a.done + a.failed) this.log(`admin voids: ${a.done} done, ${a.failed} failed`);
    if (this.now() - this.lastCompetitions > 15 * 60_000) {
      this.lastCompetitions = this.now();
      const c = await finalizeCompetitions(this.d.pool);
      if (c.finalized.length) this.log(`competitions finalized: ${c.finalized.length}`);
    }
  }

  async run(): Promise<void> {
    let lastSchedule = 0;
    while (!this.stopped) {
      try {
        if (this.now() - lastSchedule > 60_000) { lastSchedule = this.now(); await this.schedulePass(); }
        await this.jobsPass();
      } catch (err) {
        this.log(`pass failed: ${(err as Error).message}`); // keep going; the next pass retries
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  stop() {
    this.stopped = true;
    for (const s of this.following.values()) s.stop();
  }
}
