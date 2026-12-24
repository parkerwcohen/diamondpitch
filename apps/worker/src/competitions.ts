import type { Pool } from "pg";

export type CompetitionPeriod = "day" | "week" | "month" | "season";
export interface FinalizeReport { finalized: Array<{ periodType: string; periodStart: string; scope: string; leagueId: string | null; entrants: number }>; waiting: string[] }

/**
 * Freeze the results of every daily, weekly, monthly and season competition whose period is over and
 * whose games are all final with nothing left to settle. Global (fans who show on leaderboards)
 * and every league (its members). Idempotent: a finalized competition is never written again.
 * Winners get a notification. Titles only, no prizes.
 */
export async function finalizeCompetitions(pool: Pool, opts: { today?: string } = {}): Promise<FinalizeReport> {
  const report: FinalizeReport = { finalized: [], waiting: [] };
  const today = opts.today ?? (await pool.query(`select public.today_et()::text as d`)).rows[0].d;
  const candidates = await pool.query(
    `select distinct e.period_type, e.period_start::text as period_start, public.period_end(e.period_type, e.period_start)::text as period_end
       from public.leaderboard_entries e
      where e.period_type in ('day','week','month','season') and public.period_end(e.period_type, e.period_start) < $1::date
        and (e.graded > 0 or e.points <> 0)
        and (not exists (select 1 from public.competitions c where c.scope = 'global' and c.period_type = e.period_type and c.period_start = e.period_start)
             -- a league this fan belongs to has no result for the period yet (leagues nobody played in are skipped)
             or exists (select 1 from public.league_members m join public.leagues l on l.id = m.league_id and l.deleted_at is null
                         where m.user_id = e.user_id
                           and not exists (select 1 from public.competitions c where c.scope = 'league' and c.league_id = l.id
                                             and c.period_type = e.period_type and c.period_start = e.period_start)))
      order by 2, 1`,
    [today],
  );
  for (const p of candidates.rows as Array<{ period_type: CompetitionPeriod; period_start: string; period_end: string }>) {
    const complete = (await pool.query(`select public.period_complete($1, $2) as ok`, [p.period_start, p.period_end])).rows[0].ok;
    if (!complete) { report.waiting.push(`${p.period_type} ${p.period_start}`); continue; }
    const c = await pool.connect();
    try {
      await c.query("begin");
      // Global, then only leagues with a member who played in this period and no result yet.
      const scopes = await c.query(
        `select null::uuid as league_id
          where not exists (select 1 from public.competitions c where c.scope = 'global' and c.period_type = $1 and c.period_start = $2)
         union all
         select distinct m.league_id from public.leaderboard_entries e
           join public.league_members m on m.user_id = e.user_id
           join public.leagues l on l.id = m.league_id and l.deleted_at is null
          where e.period_type = $1 and e.period_start = $2 and (e.graded > 0 or e.points <> 0)
            and not exists (select 1 from public.competitions c where c.scope = 'league' and c.league_id = m.league_id
                              and c.period_type = $1 and c.period_start = $2)`,
        [p.period_type, p.period_start],
      );
      for (const { league_id } of scopes.rows as Array<{ league_id: string | null }>) {
        const entrants = await c.query(
          `select e.user_id, e.points, e.graded, e.correct, rank() over (order by e.points desc)::int as rank
             from public.leaderboard_entries e
             join public.profiles pr on pr.id = e.user_id and pr.deleted_at is null
            where e.period_type = $1 and e.period_start = $2 and (e.graded > 0 or e.points <> 0)
              and case when $3::uuid is null then pr.show_on_leaderboards
                       else exists (select 1 from public.league_members m where m.league_id = $3 and m.user_id = e.user_id) end`,
          [p.period_type, p.period_start, league_id],
        );
        if (!entrants.rowCount) continue;
        const ins = await c.query(
          `insert into public.competitions (scope, league_id, period_type, period_start, period_end, entrants)
           values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning id`,
          [league_id ? "league" : "global", league_id, p.period_type, p.period_start, p.period_end, entrants.rowCount],
        );
        if (!ins.rowCount) continue;
        const id = ins.rows[0].id as string;
        const rows = entrants.rows;
        await c.query(
          `insert into public.competition_results (competition_id, user_id, rank, points, graded, correct)
           select $1, * from unnest($2::uuid[], $3::int[], $4::int[], $5::int[], $6::int[])`,
          [id, rows.map((r) => r.user_id), rows.map((r) => r.rank), rows.map((r) => r.points), rows.map((r) => r.graded), rows.map((r) => r.correct)],
        );
        const label = { day: "Daily", week: "Weekly", month: "Monthly", season: "Season" }[p.period_type];
        const where = league_id ? (await c.query(`select name from public.leagues where id = $1`, [league_id])).rows[0].name : "Diamond Pitch";
        for (const w of rows.filter((r) => r.rank === 1)) {
          await c.query(
            `insert into public.notifications (user_id, type, title, body, data) values ($1, 'competition_won', $2, $3, $4)`,
            [w.user_id, `${label} champion!`, `You won the ${label.toLowerCase()} competition in ${where} with ${w.points} points.`,
              JSON.stringify({ competitionId: id, periodType: p.period_type, periodStart: p.period_start, leagueId: league_id })],
          );
          const badge = league_id ? "league_champion" : { day: "daily_champion", week: "weekly_champion", month: null, season: "season_champion" }[p.period_type];
          if (badge) await c.query(`select public.award_achievement($1, $2, $3)`, [w.user_id, badge, JSON.stringify({ competitionId: id })]);
          await c.query(`select public.add_activity($1, 'competition_won', $2, $3, $4)`,
            [w.user_id, league_id, JSON.stringify({ label, where, points: w.points }), `comp:${id}`]);
        }
        report.finalized.push({ periodType: p.period_type, periodStart: p.period_start, scope: league_id ? "league" : "global", leagueId: league_id, entrants: rows.length });
      }
      await c.query(
        `insert into public.audit_log (actor, action, entity, entity_id, details) values ('worker', 'competitions_finalized', 'period', $1, $2)`,
        [`${p.period_type}:${p.period_start}`, JSON.stringify({ count: report.finalized.length })],
      );
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
  return report;
}
