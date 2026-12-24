import type { Pool, PoolClient } from "pg";
import { type GradedPick,
  gradePrediction, initialAtBat, ledgerEntriesFor, transition,
  type AtBatEffect, type AtBatEvent, type AtBatState, type FinalResult, type Outcome,
} from "@dp/baseball";
import type { MarketState } from "@dp/core";
import { inputsHash, price, type OddsConfig } from "@dp/odds";
import type { FeedHealthUpdate, GameEvent, PlayerRef, Scoreboard, TeamRef, VenueRef } from "@dp/providers";
import type { OddsProvider } from "./odds-provider";
import { applyIncrement, computeFromSource, lockUserStats, writeUserStats, type StatsRow } from "./user-stats";
import { applyLeaderboardDeltas, rebuildLeaderboard } from "./leaderboards";
import { afterCorrection, afterGameFinal, afterGameLive, afterSettlement, type WinEvent } from "./social";

export interface EngineOptions {
  odds: OddsProvider;
  /** Picks changed up to this long after the provider's first-pitch time still count (clock skew). */
  lateGraceMs?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /**
   * Badges and challenges are queued by settlement and processed right after commit. In production the
   * worker does this in the background so the next feed event isn't delayed; tests wait for it.
   */
  backgroundRetention?: boolean;
}

export interface HandleResult {
  duplicate: boolean;
  effects: AtBatEffect[];
}

interface AtBatRow {
  id: string;
  game_id: string;
  at_bat_index: number;
  batter_id: string | null;
  pitcher_id: string | null;
  state: MarketState;
  lock_provider_ts: Date | null;
  result_code: string | null;
  outcome: Outcome | null;
  pending_void_reason: string | null;
  on_hold: boolean;
  version: number;
  admin_voided?: boolean;
}

const providerOf = (pid: string) => (pid.startsWith("replay-") ? "replay" : "mlb");
const TERMINAL_GAME = new Set(["final", "cancelled", "postponed"]);
const PAUSING_GAME = new Set(["suspended", "delayed"]);

/**
 * Applies normalized provider events to the database. One event = one transaction,
 * serialized per game with an advisory lock, de-duplicated by idempotency key.
 * All game rules live in @dp/baseball; this class only persists their effects.
 */
export class GameEngine {
  private lateGraceMs: number;
  constructor(private pool: Pool, private opts: EngineOptions) {
    this.lateGraceMs = opts.lateGraceMs ?? 1000;
  }

  private log(msg: string, extra?: Record<string, unknown>) {
    this.opts.log?.(msg, extra);
  }

  private retentionPending = false;
  private draining: Promise<number> | null = null;

  /** Process queued badge/challenge checks (fans whose picks were graded or whose game ended). */
  async drainRetention(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = (await this.pool.query(`select public.process_retention_queue(500) as n`)).rows[0].n as number;
      total += n;
      if (n < 500) return total;
    }
  }

  private rankDates = new Set<string>();
  private lastRankRefresh = 0;

  /** Re-rank the global boards (day/week/month/season) for game dates whose points changed. */
  async refreshRanks(): Promise<void> {
    const dates = [...this.rankDates];
    this.rankDates.clear();
    for (const d of dates) await this.pool.query(`select public.refresh_leaderboard_ranks_for($1::date)`, [d]);
    this.lastRankRefresh = Date.now();
  }

  private async afterCommit(): Promise<void> {
    if (this.rankDates.size && !this.opts.backgroundRetention) await this.refreshRanks();
    if (!this.retentionPending && !this.rankDates.size) return;
    this.retentionPending = false;
    if (!this.opts.backgroundRetention) { await this.drainRetention(); return; }
    if (this.draining) { this.retentionPending = true; return; } // the running drain loops again below
    this.draining = (async () => {
      let n = 0;
      do {
        this.retentionPending = false;
        // Ranks first (fans reload the board ~2 s after a settlement), at most every 3 s across games.
        if (this.rankDates.size) {
          const wait = 3000 - (Date.now() - this.lastRankRefresh);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          await this.refreshRanks();
        }
        n += await this.drainRetention();
      } while (this.retentionPending || this.rankDates.size);
      return n;
    })().catch((err) => { this.log("retention queue failed (retried by the next pass)", { error: String(err) }); return 0; })
      .finally(() => { this.draining = null; });
  }

  async handle(e: GameEvent): Promise<HandleResult> {
    const c = await this.pool.connect();
    try {
      await c.query("begin");
      const gameId = e.kind === "GAME_INFO" ? await this.upsertGame(c, e) : await this.gameIdFor(c, e.providerGameId);
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [gameId]);

      const ins = await c.query(
        `insert into public.game_events (game_id, idempotency_key, kind, at_bat_index, provider_ts, payload)
         values ($1, $2, $3, $4, $5, $6) on conflict (idempotency_key) do nothing returning id`,
        [gameId, e.idempotencyKey, e.kind, "atBatIndex" in e ? e.atBatIndex : null, e.providerTs, JSON.stringify(e)],
      );
      if (!ins.rowCount) {
        await c.query("rollback");
        await this.pool.query(
          `insert into public.feed_health (game_id, duplicates_dropped) values ($1, 1)
           on conflict (game_id) do update set duplicates_dropped = feed_health.duplicates_dropped + 1`,
          [gameId],
        );
        return { duplicate: true, effects: [] };
      }

      const effects = await this.dispatch(c, gameId, e);

      await c.query(
        `update public.games set last_event_at = greatest(coalesce(last_event_at, $2::timestamptz), $2::timestamptz) where id = $1`,
        [gameId, e.providerTs],
      );
      await c.query(
        `insert into public.feed_health (game_id, events_processed, last_change_at) values ($1, 1, now())
         on conflict (game_id) do update set events_processed = feed_health.events_processed + 1, last_change_at = now()`,
        [gameId],
      );
      await c.query("commit");
      await this.afterCommit();
      return { duplicate: false, effects };
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  /**
   * Admin void (requested in the admin screen, carried out here because only this code writes points).
   * Open picks are voided; locked picks are voided with no points; already-settled picks are reversed
   * through the ledger like a scoring correction. Afterwards the feed can't change this at-bat.
   */
  async adminVoidAtBat(atBatId: string, reason: string, actor: string): Promise<{ ok: boolean; reason?: string; reversed?: number }> {
    const c = await this.pool.connect();
    try {
      await c.query("begin");
      const g = await c.query(`select game_id from public.at_bats where id = $1`, [atBatId]);
      if (!g.rowCount) { await c.query("rollback"); return { ok: false, reason: "not_found" }; }
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [g.rows[0].game_id]);
      const row = (await c.query(`select * from public.at_bats where id = $1 for update`, [atBatId])).rows[0] as AtBatRow;
      if (row.admin_voided) { await c.query("rollback"); return { ok: false, reason: "already_voided" }; }
      if (row.state === "UPCOMING" || row.state === "CANCELLED") { await c.query("rollback"); return { ok: false, reason: "nothing_to_void" }; }

      const wasGraded = row.state === "SETTLED" || row.state === "VOIDED";
      const version = row.version + 1;
      const before = (await c.query(`select coalesce(sum(points), 0)::int s from public.point_transactions t join public.predictions p on p.id = t.prediction_id where p.at_bat_id = $1`, [atBatId])).rows[0].s as number;
      await c.query(`update public.predictions set status = 'void', void_reason = 'admin' where at_bat_id = $1 and status = 'open'`, [atBatId]);
      // Locked picks become "graded" as void (no points); settle() picks up every non-open pick.
      await c.query(
        `update public.at_bats set state = 'VOIDED', outcome = null, version = $2, void_reason = 'admin', admin_voided = true, on_hold = false,
                pending_void_reason = null, settled_at = coalesce(settled_at, now()) where id = $1`,
        [atBatId, version],
      );
      const correction: AtBatEffect | undefined = wasGraded ? { type: "CORRECTION", fromCode: row.result_code, toCode: "admin_void", version } : undefined;
      await this.settle(c, { ...row, state: "VOIDED", outcome: null, version, admin_voided: true }, version, { kind: "VOID", reason: "admin" }, null, "admin", correction, reason);
      await c.query(
        `insert into public.audit_log (actor, action, entity, entity_id, details) values ($1, 'admin_void', 'at_bat', $2, $3)`,
        [actor, atBatId, JSON.stringify({ reason, fromState: row.state, fromOutcome: row.outcome, pointsBefore: before })],
      );
      await c.query("commit");
      await this.afterCommit();
      this.log("admin void", { atBatId, reason, pointsReversed: before });
      return { ok: true, reversed: before };
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  /** Feed health from the source. A stale feed pauses predictions for that game. */
  async setFeedHealth(h: FeedHealthUpdate): Promise<void> {
    const r = await this.pool.query(`select id from public.games where provider = $1 and provider_game_id = $2`, [providerOf(h.providerGameId), h.providerGameId]);
    if (!r.rowCount) return;
    const gameId = r.rows[0].id as string;
    await this.pool.query(
      `insert into public.feed_health (game_id, last_poll_at, last_success_at, lag_ms, consecutive_errors, last_error)
       values ($1, now(), case when $2::boolean then now() end, $3, case when $2::boolean then 0 else 1 end, $4)
       on conflict (game_id) do update set
         last_poll_at = now(),
         last_success_at = case when $2::boolean then now() else feed_health.last_success_at end,
         lag_ms = coalesce($3::int, feed_health.lag_ms),
         consecutive_errors = case when $2::boolean then 0 else feed_health.consecutive_errors + 1 end,
         last_error = coalesce($4::text, feed_health.last_error)`,
      [gameId, h.ok, h.lagMs ?? null, h.error ?? null],
    );
    if (h.stale) {
      await this.pool.query(`update public.games set feed_state = 'paused', paused_reason = 'feed_stale' where id = $1 and feed_state <> 'paused'`, [gameId]);
      this.log("predictions paused: feed stale", { gameId });
    } else if (h.ok) {
      await this.pool.query(`update public.games set feed_state = 'ok', paused_reason = null where id = $1 and paused_reason = 'feed_stale'`, [gameId]);
    }
  }

  // ───────────────────────── dispatch ─────────────────────────

  private async dispatch(c: PoolClient, gameId: string, e: GameEvent): Promise<AtBatEffect[]> {
    switch (e.kind) {
      case "GAME_INFO":
        return [];
      case "GAME_STATUS":
        return this.onGameStatus(c, gameId, e.status, e.detailedStatus);
      case "AT_BAT_START": {
        const batterId = await this.upsertPlayer(c, e.batter);
        const pitcherId = await this.upsertPlayer(c, e.pitcher);
        await this.updateScoreboard(c, gameId, e.scoreboard, { current_at_bat_index: e.atBatIndex, status: "live" });
        const ab = await this.loadAtBat(c, gameId, e.atBatIndex, { inning: e.inning, half: e.half, batterId, pitcherId });
        if (!ab.pitcher_id) await c.query(`update public.at_bats set pitcher_id = $2 where id = $1`, [ab.id, pitcherId]);
        const effects = await this.apply(c, ab, { type: "OPEN", batterId });
        // Fill in identity for at-bats created out of order (e.g. pitch arrived first).
        await c.query(`update public.at_bats set batter_id = coalesce(batter_id, $2), pitcher_id = coalesce(pitcher_id, $3), inning = $4, half = $5 where id = $1`, [ab.id, batterId, pitcherId, e.inning, e.half]);
        return effects;
      }
      case "PITCH": {
        await this.updateScoreboard(c, gameId, e.scoreboard);
        const ab = await this.loadAtBat(c, gameId, e.atBatIndex);
        return this.apply(c, ab, e.isIntentionalBall ? { type: "IBB_SIGNALED", providerTs: e.providerTs } : { type: "FIRST_PITCH", providerTs: e.providerTs });
      }
      case "BATTER_CHANGE": {
        const batterId = await this.upsertPlayer(c, e.batter);
        const ab = await this.loadAtBat(c, gameId, e.atBatIndex);
        return this.apply(c, ab, { type: "BATTER_CHANGED", batterId });
      }
      case "PITCHER_CHANGE": {
        const pitcherId = await this.upsertPlayer(c, e.pitcher);
        const ab = await this.loadAtBat(c, gameId, e.atBatIndex);
        await c.query(`update public.at_bats set pitcher_id = $2 where id = $1`, [ab.id, pitcherId]);
        return this.apply(c, { ...ab, pitcher_id: pitcherId }, { type: "PITCHER_CHANGED", pitcherId });
      }
      case "AT_BAT_RESULT": {
        await this.updateScoreboard(c, gameId, e.scoreboard, { last_play_description: e.description });
        const ab = await this.loadAtBat(c, gameId, e.atBatIndex);
        await c.query(`update public.at_bats set result_description = $2 where id = $1`, [ab.id, e.description]);
        return this.apply(c, ab, { type: "RESULT", resultCode: e.resultCode, providerTs: e.providerTs });
      }
    }
  }

  private async onGameStatus(c: PoolClient, gameId: string, status: string, detailed: string): Promise<AtBatEffect[]> {
    await c.query(`update public.games set status = $2, detailed_status = $3 where id = $1`, [gameId, status, detailed]);
    if (PAUSING_GAME.has(status)) {
      await c.query(`update public.games set feed_state = 'paused', paused_reason = $2 where id = $1`, [gameId, status]);
    } else if (status === "live") {
      await c.query(`update public.games set feed_state = 'ok', paused_reason = null where id = $1 and paused_reason in ('suspended','delayed')`, [gameId]);
    }
    if (status === "live") await afterGameLive(c, gameId);
    if (!TERMINAL_GAME.has(status)) return [];
    // Game over (or never happening): close every at-bat that can't finish.
    const open = await c.query(`select * from public.at_bats where game_id = $1 and state in ('UPCOMING','OPEN','LOCKED') order by at_bat_index for update`, [gameId]);
    const effects: AtBatEffect[] = [];
    for (const row of open.rows as AtBatRow[]) {
      effects.push(...(await this.apply(c, row, { type: "CANCEL", reason: status === "final" ? "game_ended" : status })));
    }
    if (status === "final") { await afterGameFinal(c, gameId); this.retentionPending = true; }
    return effects;
  }

  // ───────────────────────── at-bat state ─────────────────────────

  private async loadAtBat(
    c: PoolClient, gameId: string, index: number,
    init?: { inning: number; half: string; batterId: string; pitcherId: string },
  ): Promise<AtBatRow> {
    await c.query(
      `insert into public.at_bats (game_id, at_bat_index, inning, half, batter_id, pitcher_id)
       values ($1, $2, $3, $4, $5, $6) on conflict (game_id, at_bat_index) do nothing`,
      [gameId, index, init?.inning ?? null, init?.half ?? null, init?.batterId ?? null, init?.pitcherId ?? null],
    );
    // FOR UPDATE conflicts with submit_prediction's FOR SHARE: picks and state changes never interleave.
    const r = await c.query(`select * from public.at_bats where game_id = $1 and at_bat_index = $2 for update`, [gameId, index]);
    return r.rows[0] as AtBatRow;
  }

  private toState(row: AtBatRow): AtBatState {
    return {
      ...initialAtBat(row.batter_id),
      state: row.state,
      lockedProviderTs: row.lock_provider_ts ? row.lock_provider_ts.toISOString() : null,
      resultCode: row.result_code,
      outcome: row.outcome,
      pendingVoidReason: row.pending_void_reason,
      onHold: row.on_hold,
      version: row.version,
    };
  }

  private async apply(c: PoolClient, row: AtBatRow, ev: AtBatEvent): Promise<AtBatEffect[]> {
    // An admin voided this at-bat: the feed can no longer change it (or its points).
    if (row.admin_voided) return [{ type: "IGNORED", reason: "admin_voided" }];
    const before = this.toState(row);
    const { next, effects } = transition(before, ev);

    await c.query(
      `update public.at_bats set
         state = $2::public.at_bat_state, batter_id = $3, lock_provider_ts = $4, result_code = $5, outcome = $6,
         pending_void_reason = $7, on_hold = $8, version = $9::int,
         opened_at = case when $2::public.at_bat_state = 'OPEN' and opened_at is null then now() else opened_at end,
         settled_at = case when $2::public.at_bat_state in ('SETTLED','VOIDED') and $9::int > version then now() else settled_at end
       where id = $1`,
      [row.id, next.state, next.batterId, next.lockedProviderTs, next.resultCode, next.outcome, next.pendingVoidReason, next.onHold, next.version],
    );

    const fresh: AtBatRow = { ...row, state: next.state, batter_id: next.batterId, outcome: next.outcome, version: next.version,
      lock_provider_ts: next.lockedProviderTs ? new Date(next.lockedProviderTs) : null };

    if (before.state !== "OPEN" && next.state === "OPEN") await this.createSnapshot(c, fresh);

    const correction = effects.find((x) => x.type === "CORRECTION");
    for (const eff of effects) {
      switch (eff.type) {
        case "LOCK":
          await c.query(`update public.at_bats set locked_at = clock_timestamp() where id = $1`, [row.id]);
          await c.query(`update public.predictions set status = 'locked' where at_bat_id = $1 and status = 'open'`, [row.id]);
          break;
        case "REPRICE":
          await this.createSnapshot(c, fresh);
          if (eff.voidExistingPicks) {
            await c.query(`update public.predictions set status = 'void', void_reason = $2 where at_bat_id = $1 and status = 'open'`, [row.id, eff.reason]);
          }
          break;
        case "CANCEL":
          await c.query(`update public.predictions set status = 'void', void_reason = 'cancelled' where at_bat_id = $1 and status = 'open'`, [row.id]);
          await c.query(`update public.at_bats set void_reason = $2 where id = $1`, [row.id, eff.reason]);
          break;
        case "SETTLE":
          await this.settle(c, fresh, eff.version, { kind: "OUTCOME", outcome: eff.outcome }, eff.resultCode, null, correction);
          break;
        case "VOID":
          await c.query(`update public.at_bats set void_reason = $2 where id = $1`, [row.id, eff.reason]);
          await this.settle(c, fresh, eff.version, { kind: "VOID", reason: eff.reason }, eff.resultCode, eff.reason, correction);
          break;
        case "CORRECTION":
          await c.query(
            `insert into public.audit_log (actor, action, entity, entity_id, details) values ('worker', 'scoring_correction', 'at_bat', $1, $2)`,
            [row.id, JSON.stringify(eff)],
          );
          this.log("scoring correction", { atBatId: row.id, ...eff });
          break;
        case "HOLD":
          this.log("at-bat on hold: scorer ruling pending", { atBatId: row.id });
          break;
        case "IGNORED":
          break;
      }
    }
    return effects;
  }

  // ───────────────────────── odds ─────────────────────────

  private async createSnapshot(c: PoolClient, ab: AtBatRow): Promise<string> {
    const g = await c.query(`select extract(year from coalesce(stats_as_of, official_date))::int as season from public.games where id = $1`, [ab.game_id]);
    const out = await this.opts.odds.compute(c, { gameId: ab.game_id, atBatId: ab.id, season: g.rows[0].season, batterId: ab.batter_id, pitcherId: ab.pitcher_id });
    const model = await c.query(`select id, validated from public.model_versions where name = $1`, [out.modelName]);
    if (!model.rowCount) throw new Error(`model_versions row missing for ${out.modelName}`);
    const cfgRow = await c.query(`select * from public.odds_config_versions where active limit 1`);
    if (!cfgRow.rowCount) throw new Error("no active odds_config_versions row");
    const r = cfgRow.rows[0];
    const cfg: OddsConfig = {
      version: r.version, rewardFactor: Number(r.reward_factor), baseReward: Number(r.base_reward),
      minMultiplier: Number(r.min_multiplier), maxMultiplier: Number(r.max_multiplier),
    };
    const priced = price(out.raw, cfg);
    const ins = await c.query(
      `insert into public.odds_snapshots (at_bat_id, model_version_id, config_version_id, probabilities, void_probability, multipliers, points, inputs, inputs_hash, validated)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [ab.id, model.rows[0].id, r.id, JSON.stringify(priced.probabilities), priced.voidProbability, JSON.stringify(priced.multipliers),
        JSON.stringify(priced.points), JSON.stringify(out.inputs), inputsHash({ ...out.inputs, model: out.modelName, cfg: cfg.version }), model.rows[0].validated],
    );
    await c.query(`update public.at_bats set current_snapshot_id = $2 where id = $1`, [ab.id, ins.rows[0].id]);
    return ins.rows[0].id;
  }

  // ───────────────────────── settlement & ledger ─────────────────────────

  private async settle(
    c: PoolClient, ab: AtBatRow, version: number, result: FinalResult,
    resultCode: string | null, reason: string | null, correction: AtBatEffect | undefined,
    adminNote?: string,
  ): Promise<void> {
    const kind = correction ? "correction" : result.kind === "OUTCOME" ? "settle" : "void";
    const s = await c.query(
      `insert into public.settlements (at_bat_id, version, kind, outcome, result_code, reason)
       values ($1,$2,$3,$4,$5,$6) on conflict (at_bat_id, version) do nothing returning id`,
      [ab.id, version, kind, result.kind === "OUTCOME" ? result.outcome : null, resultCode, reason],
    );
    if (!s.rowCount) {
      this.log("settlement already exists; skipping", { atBatId: ab.id, version });
      return;
    }
    const settlementId = s.rows[0].id as string;
    const lockTs = ab.lock_provider_ts ? ab.lock_provider_ts.toISOString() : null;

    // Every pick that was locked in (picks voided before lock by a batter change/cancel are excluded).
    const preds = await c.query(
      `select p.id, p.user_id, p.outcome, p.points_if_correct, p.picked_at, p.status, p.graded_at,
              coalesce((select sum(points) from public.point_transactions t where t.prediction_id = p.id), 0)::int as paid
         from public.predictions p
        where p.at_bat_id = $1
          and p.status <> 'open'
          and not (p.status = 'void' and p.void_reason in ('batter_changed','cancelled'))
        for update of p`,
      [ab.id],
    );

    // Lock the affected fans' stats rows up front (user_id order) so stats updates serialize.
    const stats = await lockUserStats(c, preds.rows.map((p) => p.user_id as string));
    const firstGrades: Array<{ userId: string; pick: GradedPick; pointsDelta: number }> = [];

    // Grade in memory, then write the ledger and the picks in two set-based statements (thousands of fans per at-bat).
    const ledger = { user: [] as string[], pred: [] as string[], kind: [] as string[], points: [] as number[] };
    const upd = { id: [] as string[], status: [] as string[], points: [] as number[], reason: [] as Array<string | null> };
    for (const p of preds.rows) {
      const g = gradePrediction(
        { id: p.id, outcome: p.outcome, pointsIfCorrect: p.points_if_correct, updatedAt: new Date(p.picked_at).toISOString() },
        result, lockTs, this.lateGraceMs,
      );
      const rows = ledgerEntriesFor(p.id, p.paid, g.entitled, Boolean(correction));
      for (const r of rows) { ledger.user.push(p.user_id); ledger.pred.push(p.id); ledger.kind.push(r.kind); ledger.points.push(r.points); }
      upd.id.push(p.id); upd.status.push(g.status); upd.points.push(g.entitled);
      upd.reason.push(g.status === "void" && result.kind === "VOID" ? result.reason : null);
      if (!p.graded_at) {
        firstGrades.push({ userId: p.user_id, pick: { status: g.status, outcome: p.outcome }, pointsDelta: rows.reduce((a, r) => a + r.points, 0) });
      }
      if (correction && rows.length) {
        await c.query(
          `insert into public.notifications (user_id, type, title, body, data) values ($1, 'scoring_correction', $2, $3, $4)`,
          [p.user_id, "Scoring change",
            adminNote
              ? `An at-bat was voided by Diamond Pitch (${adminNote}). Your pick there: ${p.paid} → ${g.entitled} points.`
              : `An official scoring change re-graded one of your picks: ${p.paid} → ${g.entitled} points.`,
            JSON.stringify({ atBatId: ab.id, predictionId: p.id, before: p.paid, after: g.entitled, settlementId })],
        );
      }
    }

    if (ledger.pred.length) {
      await c.query(
        `insert into public.point_transactions (user_id, prediction_id, settlement_id, game_id, kind, points)
         select u, p, $5, $6, k::public.ledger_kind, pts from unnest($1::uuid[], $2::uuid[], $3::text[], $4::int[]) as v(u, p, k, pts)
         on conflict (prediction_id, settlement_id, kind) do nothing`,
        [ledger.user, ledger.pred, ledger.kind, ledger.points, settlementId, ab.game_id],
      );
    }
    if (upd.id.length) {
      await c.query(
        `update public.predictions p set status = v.st::public.prediction_status, points_awarded = v.pts, void_reason = v.vr,
                graded_at = coalesce(p.graded_at, clock_timestamp())
           from unnest($1::uuid[], $2::text[], $3::int[], $4::text[]) as v(id, st, pts, vr) where p.id = v.id`,
        [upd.id, upd.status, upd.points, upd.reason],
      );
    }

    const gameDate = (await c.query(`select official_date::text as d from public.games where id = $1`, [ab.game_id])).rows[0].d as string;
    this.rankDates.add(gameDate);
    if (correction) {
      // A re-grade can change history (accuracy, streaks, standings): rebuild those fans from source.
      await writeUserStats(c, [...(await computeFromSource(c, [...stats.keys()])).values()]);
      await rebuildLeaderboard(c, [...stats.keys()], [gameDate]);
      await afterCorrection(c, ab.game_id);
    } else {
      await applyLeaderboardDeltas(c, gameDate, firstGrades.map((f) => ({
        userId: f.userId, points: f.pointsDelta,
        graded: f.pick.status === "won" || f.pick.status === "lost" ? 1 : 0,
        correct: f.pick.status === "won" ? 1 : 0,
      })));
      const updated: StatsRow[] = [];
      const wins: WinEvent[] = [];
      for (const f of firstGrades) {
        const before = stats.get(f.userId)!;
        const next = applyIncrement(before, f.pick, f.pointsDelta);
        stats.set(f.userId, next);
        updated.push(next);
        if (f.pick.status === "won") {
          wins.push({ userId: f.userId, outcome: f.pick.outcome, points: f.pointsDelta, streakBefore: before.currentStreak, streakAfter: next.currentStreak });
        }
      }
      await writeUserStats(c, updated);
      await afterSettlement(c, ab.id, gameDate, wins, firstGrades.map((f) => ({ userId: f.userId, points: f.pointsDelta })));
      this.retentionPending = true;
    }
  }

  // ───────────────────────── reference data ─────────────────────────

  private async gameIdFor(c: PoolClient, providerGameId: string): Promise<string> {
    const r = await c.query(`select id from public.games where provider = $1 and provider_game_id = $2`, [providerOf(providerGameId), providerGameId]);
    if (!r.rowCount) throw new Error(`Unknown game ${providerGameId}: a GAME_INFO event must come first`);
    return r.rows[0].id;
  }

  async upsertScheduledGame(g: { providerGameId: string; officialDate: string; scheduledStart: string; home: TeamRef; away: TeamRef; venue?: VenueRef; status: string; detailedStatus: string }): Promise<string> {
    const c = await this.pool.connect();
    try {
      return await this.upsertGame(c, { ...g, sourceGameId: undefined });
    } finally {
      c.release();
    }
  }

  private async upsertGame(
    c: PoolClient,
    e: { providerGameId: string; officialDate: string; scheduledStart: string; home: TeamRef; away: TeamRef; venue?: VenueRef; status: string; detailedStatus: string; sourceGameId?: string; statsAsOf?: string },
  ): Promise<string> {
    const home = await this.upsertTeam(c, e.home);
    const away = await this.upsertTeam(c, e.away);
    const venue = e.venue ? await this.upsertVenue(c, e.venue) : null;
    const provider = providerOf(e.providerGameId);
    const r = await c.query(
      `insert into public.games (provider, provider_game_id, source_game_id, official_date, scheduled_start, status, detailed_status, home_team_id, away_team_id, venue_id, is_replay, stats_as_of)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (provider, provider_game_id) do update set
         official_date = excluded.official_date, stats_as_of = excluded.stats_as_of, scheduled_start = excluded.scheduled_start,
         home_team_id = excluded.home_team_id, away_team_id = excluded.away_team_id, venue_id = excluded.venue_id,
         status = case when games.status in ('scheduled','pregame') then excluded.status else games.status end,
         detailed_status = case when games.status in ('scheduled','pregame') then excluded.detailed_status else games.detailed_status end
       returning id`,
      [provider, e.providerGameId, e.sourceGameId ?? null, e.officialDate, e.scheduledStart, e.status, e.detailedStatus, home, away, venue, provider === "replay", e.statsAsOf ?? null],
    );
    return r.rows[0].id;
  }

  private async upsertTeam(c: PoolClient, t: TeamRef): Promise<string> {
    const r = await c.query(
      `insert into public.teams (provider_id, abbreviation, name, short_name) values ($1,$2,$3,$4)
       on conflict (provider, provider_id) do update set abbreviation = excluded.abbreviation, name = excluded.name, short_name = coalesce(excluded.short_name, teams.short_name)
       returning id`,
      [t.providerId, t.abbreviation, t.name, t.shortName ?? null],
    );
    return r.rows[0].id;
  }

  private async upsertVenue(c: PoolClient, v: VenueRef): Promise<string> {
    const r = await c.query(
      `insert into public.venues (provider_id, name) values ($1,$2)
       on conflict (provider, provider_id) do update set name = excluded.name returning id`,
      [v.providerId, v.name],
    );
    return r.rows[0].id;
  }

  private async upsertPlayer(c: PoolClient, p: PlayerRef): Promise<string> {
    const r = await c.query(
      `insert into public.players (provider_id, full_name, bats, throws, primary_position) values ($1,$2,$3,$4,$5)
       on conflict (provider, provider_id) do update set full_name = excluded.full_name,
         bats = coalesce(excluded.bats, players.bats), throws = coalesce(excluded.throws, players.throws),
         primary_position = coalesce(excluded.primary_position, players.primary_position)
       returning id`,
      [p.providerId, p.fullName, p.bats ?? null, p.throws ?? null, p.position ?? null],
    );
    return r.rows[0].id;
  }

  private async updateScoreboard(c: PoolClient, gameId: string, sb: Scoreboard | undefined, extra: Record<string, unknown> = {}): Promise<void> {
    const sets: string[] = [];
    const vals: unknown[] = [gameId];
    const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (sb) {
      add("inning", sb.inning); add("half", sb.half); add("outs", Math.min(sb.outs, 3)); add("balls", Math.min(sb.balls, 4));
      add("strikes", Math.min(sb.strikes, 3)); add("runners", JSON.stringify(sb.runners)); add("home_score", sb.homeScore); add("away_score", sb.awayScore);
    }
    for (const [k, v] of Object.entries(extra)) {
      if (k === "status") { sets.push(`status = case when status in ('scheduled','pregame') then 'live' else status end`); continue; }
      add(k, v);
    }
    if (sets.length) await c.query(`update public.games set ${sets.join(", ")} where id = $1`, vals);
  }
}
