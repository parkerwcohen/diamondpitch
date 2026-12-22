import type { PoolClient } from "pg";

export interface LeaderboardDelta { userId: string; points: number; graded: number; correct: number }

/**
 * Add settled picks to the day/week/month/season rows for the game's date. Runs inside the
 * settlement transaction, after the fans' user_stats rows are locked (so per-fan updates serialize);
 * rows are written in user_id order.
 */
export async function applyLeaderboardDeltas(c: PoolClient, gameDate: string, deltas: LeaderboardDelta[]): Promise<void> {
  const byUser = new Map<string, LeaderboardDelta>();
  for (const d of deltas) {
    const cur = byUser.get(d.userId) ?? { userId: d.userId, points: 0, graded: 0, correct: 0 };
    byUser.set(d.userId, { userId: d.userId, points: cur.points + d.points, graded: cur.graded + d.graded, correct: cur.correct + d.correct });
  }
  const rows = [...byUser.values()].sort((a, b) => (a.userId < b.userId ? -1 : 1));
  if (!rows.length) return;
  await c.query(
    `insert into public.leaderboard_entries as e (period_type, period_start, user_id, points, graded, correct)
     select t, public.period_start(t, $1::date), u.user_id, u.points, u.graded, u.correct
       from unnest($2::uuid[], $3::int[], $4::int[], $5::int[]) as u(user_id, points, graded, correct)
       cross join unnest(array['day','week','month','season']) as t
      order by u.user_id, t
     on conflict (period_type, period_start, user_id) do update
       set points = e.points + excluded.points, graded = e.graded + excluded.graded,
           correct = e.correct + excluded.correct, updated_at = now()`,
    [gameDate, rows.map((r) => r.userId), rows.map((r) => r.points), rows.map((r) => r.graded), rows.map((r) => r.correct)],
  );
}

/** Rebuild some fans' rows for the periods containing these dates, from predictions + the ledger. */
export async function rebuildLeaderboard(c: PoolClient, userIds: string[], dates: string[]): Promise<void> {
  if (!userIds.length || !dates.length) return;
  await c.query(`select public.leaderboard_rebuild($1::uuid[], $2::date[])`, [[...userIds].sort(), dates]);
}

export interface LeaderboardMismatch { periodType: string; periodStart: string; userId: string; stored: string; truth: string }

/** Compare every stored row with the ledger-derived truth. */
export async function diffLeaderboard(c: PoolClient): Promise<LeaderboardMismatch[]> {
  const r = await c.query(
    `select coalesce(e.period_type, s.period_type) as period_type, coalesce(e.period_start, s.period_start)::text as period_start,
            coalesce(e.user_id, s.user_id) as user_id,
            case when e.user_id is null then 'missing' else format('%s pts %s/%s', e.points, e.correct, e.graded) end as stored,
            case when s.user_id is null then 'none' else format('%s pts %s/%s', s.points, s.correct, s.graded) end as truth
       from public.leaderboard_entries e
       full join public.leaderboard_source s using (period_type, period_start, user_id)
      where e.user_id is null
         or (s.user_id is null and (e.points <> 0 or e.graded <> 0 or e.correct <> 0))
         or (s.user_id is not null and (e.points, e.graded, e.correct) is distinct from (s.points, s.graded, s.correct))
      order by 3, 1, 2`,
  );
  return r.rows.map((x) => ({ periodType: x.period_type, periodStart: x.period_start, userId: x.user_id, stored: x.stored, truth: x.truth }));
}

/** Replace every leaderboard row with the ledger-derived truth (repair). */
export async function rebuildAllLeaderboards(c: PoolClient): Promise<void> {
  await c.query(`delete from public.leaderboard_entries`);
  await c.query(
    `insert into public.leaderboard_entries (period_type, period_start, user_id, points, graded, correct)
     select period_type, period_start, user_id, points, graded, correct from public.leaderboard_source`,
  );
}
