import type { PoolClient } from "pg";
import { applyPick, computeStats, normalizeStats, type GradedPick, type PickStats } from "@dp/baseball";

/**
 * user_stats maintenance. One pure function (applyPick) defines the rules; this file
 * only moves rows. Incremental at settlement, full rebuild on corrections and in the
 * reconciliation job. Both must agree, and the reconciliation job checks that they do.
 */

interface StatsRow extends PickStats {
  userId: string;
  points: number;
}

function fromDb(r: Record<string, unknown>): StatsRow {
  const s = normalizeStats({
    graded: r.graded as number, correct: r.correct as number, voids: r.voids as number, lates: r.lates as number,
    currentStreak: r.current_streak as number, longestStreak: r.longest_streak as number,
    byOutcome: r.by_outcome as PickStats["byOutcome"],
  });
  return { ...s, userId: r.user_id as string, points: Number(r.points ?? 0) };
}

/**
 * Make sure each user has a row and lock them, in user_id order (two games settling at
 * once for the same fans can't deadlock, and their updates serialize).
 */
export async function lockUserStats(c: PoolClient, userIds: string[]): Promise<Map<string, StatsRow>> {
  const ids = [...new Set(userIds)].sort();
  const out = new Map<string, StatsRow>();
  if (!ids.length) return out;
  await c.query(
    `insert into public.user_stats (user_id) select u from unnest($1::uuid[]) u order by u on conflict (user_id) do nothing`,
    [ids],
  );
  const r = await c.query(`select * from public.user_stats where user_id = any($1::uuid[]) order by user_id for update`, [ids]);
  for (const row of r.rows) out.set(row.user_id, fromDb(row));
  return out;
}

export async function writeUserStats(c: PoolClient, rows: StatsRow[]): Promise<void> {
  if (!rows.length) return;
  await c.query(
    `update public.user_stats s set
        graded = v.graded, correct = v.correct, voids = v.voids, lates = v.lates,
        current_streak = v.current_streak, longest_streak = v.longest_streak,
        by_outcome = v.by_outcome, points = v.points
       from (select * from unnest($1::uuid[], $2::int[], $3::int[], $4::int[], $5::int[], $6::int[], $7::int[], $8::jsonb[], $9::int[])
             as t(user_id, graded, correct, voids, lates, current_streak, longest_streak, by_outcome, points)) v
      where s.user_id = v.user_id`,
    [
      rows.map((r) => r.userId), rows.map((r) => r.graded), rows.map((r) => r.correct), rows.map((r) => r.voids),
      rows.map((r) => r.lates), rows.map((r) => r.currentStreak), rows.map((r) => r.longestStreak),
      rows.map((r) => JSON.stringify(r.byOutcome)), rows.map((r) => r.points),
    ],
  );
}

/** Incremental: apply one newly graded pick (and its ledger delta) per user. */
export function applyIncrement(row: StatsRow, pick: GradedPick, pointsDelta: number): StatsRow {
  return { ...applyPick(row, pick), userId: row.userId, points: row.points + pointsDelta };
}

/** Full rebuild of a user's stats from predictions (in grading order) and the ledger. */
export async function computeFromSource(c: PoolClient, userIds: string[]): Promise<Map<string, StatsRow>> {
  const ids = [...new Set(userIds)];
  const out = new Map<string, StatsRow>();
  if (!ids.length) return out;
  const picks = await c.query(
    `select user_id, status, outcome from public.predictions
      where user_id = any($1::uuid[]) and graded_at is not null
      order by user_id, graded_at, id`,
    [ids],
  );
  const byUser = new Map<string, GradedPick[]>();
  for (const p of picks.rows) {
    let list = byUser.get(p.user_id);
    if (!list) byUser.set(p.user_id, (list = []));
    list.push({ status: p.status, outcome: p.outcome });
  }
  const pts = await c.query(
    `select user_id, coalesce(sum(points), 0)::int as points from public.point_transactions where user_id = any($1::uuid[]) group by user_id`,
    [ids],
  );
  const points = new Map<string, number>(pts.rows.map((r) => [r.user_id as string, r.points as number]));
  for (const id of ids) out.set(id, { ...computeStats(byUser.get(id) ?? []), userId: id, points: points.get(id) ?? 0 });
  return out;
}

export async function rebuildUserStats(c: PoolClient, userIds: string[]): Promise<void> {
  await lockUserStats(c, userIds);
  await writeUserStats(c, [...(await computeFromSource(c, userIds)).values()]);
}

/** Field-by-field comparison used by the reconciliation job. Empty = identical. */
export function diffStats(stored: StatsRow, truth: StatsRow): string[] {
  const d: string[] = [];
  for (const k of ["graded", "correct", "voids", "lates", "currentStreak", "longestStreak", "points"] as const) {
    if (stored[k] !== truth[k]) d.push(`${k} ${stored[k]} ≠ ${truth[k]}`);
  }
  for (const o of Object.keys(truth.byOutcome) as Array<keyof PickStats["byOutcome"]>) {
    const a = stored.byOutcome[o];
    const b = truth.byOutcome[o];
    if (a.picks !== b.picks || a.correct !== b.correct) d.push(`${o} ${a.correct}/${a.picks} ≠ ${b.correct}/${b.picks}`);
  }
  return d;
}

export { fromDb as statsRowFromDb, type StatsRow };
