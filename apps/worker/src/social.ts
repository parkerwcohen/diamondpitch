import type { PoolClient } from "pg";

export interface WinEvent { userId: string; outcome: string; points: number; streakBefore: number; streakAfter: number }

/** Streak milestones worth a notification: 5, 10, then every 10. */
export function streakMilestone(before: number, after: number): number | null {
  for (let n = before + 1; n <= after; n++) if (n === 5 || (n >= 10 && n % 10 === 0)) return n;
  return null;
}

/** A correct pick that's worth showing friends: any home run call, or a long shot. */
export const BIG_CALL_POINTS = 150;
export function isBigCall(outcome: string, points: number): boolean {
  return outcome === "HOME_RUN" || points >= BIG_CALL_POINTS;
}

/**
 * Social side effects of one settlement, run in the same transaction (so they never
 * happen for points that didn't land). Notifications go through each fan's preferences
 * via a database trigger; everything is deduplicated so a replayed event can't repeat it.
 */
export async function afterSettlement(
  c: PoolClient, atBatId: string, gameDate: string, wins: WinEvent[], deltas: Array<{ userId: string; points: number }>,
): Promise<void> {
  if (wins.length) {
    const ab = (await c.query(
      `select pl.full_name as batter from public.at_bats ab left join public.players pl on pl.id = ab.batter_id where ab.id = $1`, [atBatId],
    )).rows[0] as { batter: string | null } | undefined;
    for (const w of wins) {
      const m = streakMilestone(w.streakBefore, w.streakAfter);
      if (m) {
        await c.query(`select public.notify($1, 'streak_milestone', $2, $3, $4, $5)`,
          [w.userId, `🔥 ${m} in a row!`, `You've called ${m} straight at-bats. Keep it going.`, JSON.stringify({ streak: m }), `streak:${m}:${atBatId}`]);
        await c.query(`select public.add_activity($1, 'streak', null, $2, $3)`, [w.userId, JSON.stringify({ streak: m }), `streak:${m}:${atBatId}`]);
      }
      if (isBigCall(w.outcome, w.points)) {
        await c.query(`select public.add_activity($1, 'big_call', null, $2, $3)`,
          [w.userId, JSON.stringify({ outcome: w.outcome, points: w.points, batter: ab?.batter ?? null, atBatId }), `call:${atBatId}`]);
      }
    }
  }

  // Achievements and today's challenges for everyone whose pick was just graded: queued here, checked by the
  // worker right after this transaction commits (see GameEngine.drainRetention). Each is awarded once.
  const graded = [...new Set(deltas.map((d) => d.userId))];
  if (graded.length) {
    await c.query(`insert into public.retention_queue (user_id, day) select u, $2::date from unnest($1::uuid[]) u on conflict do nothing`, [graded, gameDate]);
  }

  // "A friend passed you" on the season board: once per passer, per friend, per day.
  const up = deltas.filter((d) => d.points > 0);
  if (up.length) {
    await c.query(
      `with d(user_id, delta) as (select * from unnest($1::uuid[], $2::int[])),
            season as (select public.period_start('season', $3::date) as ps),
            me as (select le.user_id, le.points as now_pts, le.points - d.delta as before_pts
                     from public.leaderboard_entries le join d using (user_id), season
                    where le.period_type = 'season' and le.period_start = season.ps)
       select public.notify(f.user_id, 'friend_passed_you', public.display_name_of(me.user_id) || ' passed you',
                'They have ' || me.now_pts || ' season points to your ' || f.points || '. Time to answer back.',
                jsonb_build_object('username', (select username from public.profiles where id = me.user_id)),
                'passed:' || me.user_id || ':' || $3)
         from me
         join public.friendships fr on me.user_id in (fr.user_a, fr.user_b)
         join season on true
         join public.leaderboard_entries f
           on f.user_id = case when fr.user_a = me.user_id then fr.user_b else fr.user_a end
          and f.period_type = 'season' and f.period_start = season.ps
        where f.points >= me.before_pts and f.points < me.now_pts
          and f.user_id not in (select user_id from d)`,
      [up.map((d) => d.userId), up.map((d) => d.points), gameDate],
    );
  }
}

/** Game went live: favorite-team alerts (once per game; never for replays). */
export async function afterGameLive(c: PoolClient, gameId: string): Promise<void> {
  await c.query(`select public.on_game_live($1)`, [gameId]);
}

/** Game ended: recaps and awards, results notifications, challenge checks, watch party winners, rooms close. */
export async function afterGameFinal(c: PoolClient, gameId: string): Promise<void> {
  await c.query(`select public.on_game_final($1)`, [gameId]);
}

/** After a scoring change on a finished game: rebuild its recaps (awards already earned are kept). */
export async function afterCorrection(c: PoolClient, gameId: string): Promise<void> {
  await c.query(`select public.build_game_recaps(id) from public.games where id = $1 and status = 'final'`, [gameId]);
}
