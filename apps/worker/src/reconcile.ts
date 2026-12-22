import type { Pool } from "pg";
import { computeFromSource, diffStats, rebuildUserStats, statsRowFromDb } from "./user-stats";
import { diffLeaderboard, rebuildAllLeaderboards, type LeaderboardMismatch } from "./leaderboards";

export interface ReconcileReport {
  checkedUsers: number;
  statsMismatches: Array<{ userId: string; diffs: string[] }>;
  /** predictions whose points_awarded cache disagrees with their ledger rows */
  predictionMismatches: Array<{ predictionId: string; awarded: number; ledger: number }>;
  /** picks still locked on an at-bat that is already settled or voided */
  stuckPicks: number;
  /** leaderboard rows that disagree with predictions + the ledger */
  leaderboardMismatches: LeaderboardMismatch[];
  repaired: number;
  ok: boolean;
}

/**
 * Nightly check: everything derived must agree with its source.
 *  - user_stats (incremental) == full rebuild from predictions + ledger
 *  - predictions.points_awarded == sum of that prediction's ledger rows
 *  - no pick left 'locked' on a finished at-bat
 * With repair, user_stats is rebuilt for mismatched fans. The ledger is never modified.
 */
export async function reconcile(pool: Pool, opts: { repair?: boolean; batchSize?: number } = {}): Promise<ReconcileReport> {
  const batch = opts.batchSize ?? 500;
  const report: ReconcileReport = { checkedUsers: 0, statsMismatches: [], predictionMismatches: [], stuckPicks: 0, leaderboardMismatches: [], repaired: 0, ok: true };
  const c = await pool.connect();
  try {
    const users = await c.query(
      `select user_id from public.user_stats union select distinct user_id from public.predictions where graded_at is not null order by 1`,
    );
    const ids: string[] = users.rows.map((r) => r.user_id);
    for (let i = 0; i < ids.length; i += batch) {
      const slice = ids.slice(i, i + batch);
      const truth = await computeFromSource(c, slice);
      const stored = await c.query(`select * from public.user_stats where user_id = any($1::uuid[])`, [slice]);
      const storedMap = new Map(stored.rows.map((r) => [r.user_id as string, statsRowFromDb(r)]));
      for (const id of slice) {
        const t = truth.get(id)!;
        const s = storedMap.get(id);
        const diffs = s ? diffStats(s, t) : ["missing user_stats row"];
        if (diffs.length) report.statsMismatches.push({ userId: id, diffs });
      }
      report.checkedUsers += slice.length;
    }

    const preds = await c.query(
      `select p.id, p.points_awarded, coalesce(sum(t.points), 0)::int as ledger
         from public.predictions p left join public.point_transactions t on t.prediction_id = p.id
        where p.graded_at is not null
        group by p.id having p.points_awarded <> coalesce(sum(t.points), 0)`,
    );
    report.predictionMismatches = preds.rows.map((r) => ({ predictionId: r.id, awarded: r.points_awarded, ledger: r.ledger }));

    const stuck = await c.query(
      `select count(*)::int as n from public.predictions p join public.at_bats ab on ab.id = p.at_bat_id
        where p.status = 'locked' and ab.state in ('SETTLED','VOIDED')`,
    );
    report.stuckPicks = stuck.rows[0].n;

    report.leaderboardMismatches = await diffLeaderboard(c);
    if (opts.repair && report.leaderboardMismatches.length) {
      await c.query("begin");
      await rebuildAllLeaderboards(c);
      await c.query("commit");
      report.repaired += report.leaderboardMismatches.length;
    }

    if (opts.repair && report.statsMismatches.length) {
      const toFix = report.statsMismatches.map((m) => m.userId);
      for (let i = 0; i < toFix.length; i += batch) {
        await c.query("begin");
        await rebuildUserStats(c, toFix.slice(i, i + batch));
        await c.query("commit");
      }
      report.repaired += toFix.length;
    }
    report.ok = !report.statsMismatches.length && !report.predictionMismatches.length && report.stuckPicks === 0 && !report.leaderboardMismatches.length;
    await c.query(
      `insert into public.audit_log (actor, action, entity, entity_id, details) values ('worker', 'reconcile', 'system', null, $1)`,
      [JSON.stringify({
        ok: report.ok, checkedUsers: report.checkedUsers, statsMismatches: report.statsMismatches.length,
        predictionMismatches: report.predictionMismatches.length, stuckPicks: report.stuckPicks,
        leaderboardMismatches: report.leaderboardMismatches.length, repaired: report.repaired,
      })],
    );
    return report;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
