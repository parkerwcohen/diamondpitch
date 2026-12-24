-- Phase 8: scale fixes found by the 10,000-fan load test.

-- ───────── Badges and challenges leave the settlement transaction ─────────
-- Settling an at-bat used to check every fan's badges and challenges inside the transaction that holds the
-- game (about 2.4 ms per fan: ~24 s for 10,000 fans, blocking the next at-bat). They don't affect points,
-- so settlement now only queues the fans; the worker processes the queue right after commit. The queue is
-- a table, so nothing is lost if the worker restarts.
create table public.retention_queue (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  queued_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.retention_queue enable row level security;
revoke all on public.retention_queue from anon, authenticated;

create or replace function public.process_retention_queue(p_limit int default 500) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in delete from public.retention_queue q where (q.user_id, q.day) in (
             select user_id, day from public.retention_queue order by queued_at limit p_limit for update skip locked)
           returning q.user_id, q.day loop
    perform public.check_achievements(r.user_id);
    perform public.refresh_challenges(r.user_id, r.day);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.process_retention_queue(int) from public, anon, authenticated;

create or replace function public.on_game_final(p_game uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_label text; v_party record; v_winner record; v_awards jsonb; v_a jsonb; v_day date; v_u uuid;
begin
  select a.abbreviation || ' ' || g.away_score || ', ' || h.abbreviation || ' ' || g.home_score, g.official_date into v_label, v_day
    from public.games g join public.teams a on a.id = g.away_team_id join public.teams h on h.id = g.home_team_id where g.id = p_game;
  v_awards := public.build_game_recaps(p_game);

  perform public.notify(r.user_id, 'game_results', 'Final: ' || coalesce(v_label, 'game over'),
            'You scored ' || (r.data->>'points') || ' points (' || (r.data->>'correct') || ' of ' || ((r.data->>'correct')::int + (r.data->>'missed')::int) || ' correct).'
            || case when jsonb_array_length(r.data->'awards') > 0 then ' You won ' || jsonb_array_length(r.data->'awards') || case when jsonb_array_length(r.data->'awards') = 1 then ' award!' else ' awards!' end else ' See your recap.' end,
            jsonb_build_object('gameId', p_game, 'points', (r.data->>'points')::int, 'recap', true), 'results:' || p_game::text)
    from public.game_recaps r where r.game_id = p_game;

  for v_a in select * from jsonb_array_elements(v_awards) loop
    if v_a->>'award' = 'perfect_inning' then perform public.award_achievement((v_a->>'userId')::uuid, 'perfect_inning', jsonb_build_object('gameId', p_game)); end if;
    if v_a->>'award' = 'biggest_comeback' then perform public.award_achievement((v_a->>'userId')::uuid, 'comeback_king', jsonb_build_object('gameId', p_game)); end if;
  end loop;
  -- Challenges are checked just after this commits (queue), so a 10,000-fan game ends quickly.
  insert into public.retention_queue (user_id, day) select user_id, v_day from public.game_recaps where game_id = p_game on conflict do nothing;

  for v_party in select * from public.watch_parties where game_id = p_game and ended_at is null loop
    for v_winner in
      select * from (select m.user_id, coalesce(sum(t.points), 0)::int as points, rank() over (order by coalesce(sum(t.points), 0) desc) as rnk
                       from public.watch_party_members m left join public.point_transactions t on t.user_id = m.user_id and t.game_id = p_game
                      where m.party_id = v_party.id and m.removed_at is null group by m.user_id) r
       where rnk = 1 and points > 0
    loop
      perform public.add_activity(v_winner.user_id, 'party_won', null,
        jsonb_build_object('partyName', v_party.name, 'points', v_winner.points, 'game', v_label), 'party_won:' || v_party.id::text);
      perform public.party_system_message(v_party.id, '🏆 ' || public.display_name_of(v_winner.user_id) || ' wins the party with ' || v_winner.points || ' points!');
    end loop;
    perform public.party_system_message(v_party.id, 'Final: ' || coalesce(v_label, 'game over') || '. Thanks for watching!');
    update public.watch_parties set ended_at = now() where id = v_party.id;
  end loop;
end $$;

-- ───────── Live updates: Broadcast instead of Postgres Changes ─────────
-- With Postgres Changes, Supabase checks every changed row against every connected viewer: 10,000 viewers x
-- 10,000 settled picks is ~100 million checks per at-bat. Broadcast sends one small message per change to a
-- topic; phones subscribe to the topics they need. All topics are private: listening is checked below and
-- there is no insert policy, so fans can never send fake messages.
create or replace function public.rt_send(p_topic text, p_event text, p_payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(p_payload, p_event, p_topic, true);
exception when others then
  raise warning 'realtime broadcast failed: %', sqlerrm; -- never fail a write because of live updates
end $$;
revoke execute on function public.rt_send(text, text, jsonb) from public, anon, authenticated;

create or replace function public.rt_games() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Only what a viewer sees. Each broadcast is delivered (and billed) once per watching phone.
  if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.current_at_bat_index is not distinct from old.current_at_bat_index
     and new.feed_state is not distinct from old.feed_state and new.paused_reason is not distinct from old.paused_reason then return null; end if;
  perform public.rt_send('game:' || new.id, 'game', jsonb_build_object('id', new.id, 'status', new.status, 'atBat', new.current_at_bat_index, 'feed', new.feed_state));
  return null;
end $$;
create or replace function public.rt_at_bats() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.state is not distinct from old.state and new.current_snapshot_id is not distinct from old.current_snapshot_id
     and new.batter_id is not distinct from old.batter_id then return null; end if;
  perform public.rt_send('game:' || new.game_id, 'at_bat', jsonb_build_object('id', new.id, 'index', new.at_bat_index, 'state', new.state));
  if new.state in ('SETTLED', 'VOIDED') and (tg_op = 'INSERT' or old.state is distinct from new.state) then
    perform public.rt_send('scores', 'settled', jsonb_build_object('gameId', new.game_id, 'atBatId', new.id));
  end if;
  return null;
end $$;
create or replace function public.rt_notifications() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.rt_send('user:' || new.user_id, 'notification', jsonb_build_object('id', new.id, 'type', new.type));
  return null;
end $$;
create or replace function public.rt_party_messages() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.rt_send('party:' || new.party_id, 'message', jsonb_build_object('id', new.id));
  return null;
end $$;
create or replace function public.rt_watch_parties() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.rt_send('party:' || new.id, 'party', jsonb_build_object('id', new.id));
  return null;
end $$;
revoke execute on function public.rt_games(), public.rt_at_bats(), public.rt_notifications(), public.rt_party_messages(), public.rt_watch_parties()
  from public, anon, authenticated;

create trigger rt_games after update on public.games for each row execute function public.rt_games();
create trigger rt_at_bats after insert or update on public.at_bats for each row execute function public.rt_at_bats();
create trigger rt_notifications after insert on public.notifications for each row execute function public.rt_notifications();
create trigger rt_party_messages after insert or update on public.party_messages for each row execute function public.rt_party_messages();
create trigger rt_watch_parties after update on public.watch_parties for each row execute function public.rt_watch_parties();

-- Who may listen: game and score topics are for any signed-in fan (the same data is public); a fan's own
-- topic; a party's topic for its members only.
create policy dp_listen on realtime.messages for select to authenticated using (
  case
    when realtime.topic() = 'scores' or realtime.topic() ~ '^game:[0-9a-f-]{36}$' then true
    when realtime.topic() = 'user:' || auth.uid()::text then true
    when realtime.topic() ~ '^party:[0-9a-f-]{36}$' then public.party_role(substr(realtime.topic(), 7)::uuid, auth.uid()) is not null
    else false
  end
);

alter publication supabase_realtime drop table public.games, public.at_bats, public.predictions, public.point_transactions,
  public.user_stats, public.party_messages, public.notifications, public.watch_parties;


-- ───────── Global leaderboards: stored ranks ─────────
-- The load test showed every global-board request ranking the whole population (20,000 reads by 10,000 fans
-- took 3.5 minutes locally, with timeouts). Ranks are now computed once per settlement and stored.
alter table public.leaderboard_entries add column if not exists rank int, add column if not exists prev_rank int;
create index if not exists leaderboard_stored_rank_idx on public.leaderboard_entries (period_type, period_start, rank) where rank is not null;

create table public.leaderboard_rank_state (
  period_type text not null,
  period_start date not null,
  refreshed_at timestamptz not null default now(),
  total int not null default 0,
  dirty boolean not null default false,
  primary key (period_type, period_start)
);
alter table public.leaderboard_rank_state enable row level security;
revoke all on public.leaderboard_rank_state from anon, authenticated;

-- Points changed: the stored ranks for that period are out of date until the next refresh.
create or replace function public.leaderboard_mark_dirty() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.leaderboard_rank_state s set dirty = true
   where not s.dirty and (s.period_type, s.period_start) in (select distinct n.period_type, n.period_start from changed n);
  return null;
end $$;
revoke execute on function public.leaderboard_mark_dirty() from public, anon, authenticated;
create trigger leaderboard_dirty_ins after insert on public.leaderboard_entries referencing new table as changed
  for each statement execute function public.leaderboard_mark_dirty();
create trigger leaderboard_dirty_upd after update on public.leaderboard_entries referencing new table as changed
  for each statement execute function public.leaderboard_mark_dirty();

create or replace function public.refresh_leaderboard_ranks(p_type text, p_start date) returns int
language plpgsql security definer set search_path = public as $$
declare v_today date := public.today_et(); v_live boolean; v_total int;
begin
  v_live := p_type <> 'day' and v_today between p_start and public.period_end(p_type, p_start);
  create temp table if not exists _ranks (user_id uuid primary key, rk int, prk int) on commit drop;
  truncate _ranks;
  insert into _ranks
  select user_id, rank() over (order by points desc), case when v_live then rank() over (order by before_today desc) end
    from (select e.user_id, e.points,
                 e.points - case when v_live then coalesce(d.points, 0) else 0 end as before_today
            from public.leaderboard_entries e
            join public.profiles p on p.id = e.user_id and p.deleted_at is null and p.show_on_leaderboards
            left join public.leaderboard_entries d on d.user_id = e.user_id and d.period_type = 'day' and d.period_start = v_today
           where e.period_type = p_type and e.period_start = p_start) x;
  get diagnostics v_total = row_count;
  update public.leaderboard_entries e set rank = r.rk, prev_rank = r.prk from _ranks r
   where e.period_type = p_type and e.period_start = p_start and e.user_id = r.user_id
     and (e.rank is distinct from r.rk or e.prev_rank is distinct from r.prk);
  update public.leaderboard_entries e set rank = null, prev_rank = null
   where e.period_type = p_type and e.period_start = p_start and e.rank is not null
     and not exists (select 1 from _ranks r where r.user_id = e.user_id);
  insert into public.leaderboard_rank_state (period_type, period_start, refreshed_at, total, dirty)
  values (p_type, p_start, now(), v_total, false)
  on conflict (period_type, period_start) do update set refreshed_at = now(), total = excluded.total, dirty = false;
  return v_total;
end $$;

-- Every global board a game date belongs to (day, week, month, season).
create or replace function public.refresh_leaderboard_ranks_for(p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  foreach t in array array['day', 'week', 'month', 'season'] loop
    perform public.refresh_leaderboard_ranks(t, public.period_start(t, p_date));
  end loop;
end $$;
revoke execute on function public.refresh_leaderboard_ranks(text, date), public.refresh_leaderboard_ranks_for(date) from public, anon, authenticated;

create or replace function public.get_leaderboard(
  p_scope text, p_period text, p_league uuid default null, p_date date default null, p_limit int default 50
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_today date := public.today_et();
  v_date date := coalesce(p_date, public.today_et());
  v_start date;
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_rows jsonb; v_me jsonb; v_total int; v_state public.leaderboard_rank_state;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_period not in ('day','week','month','season') then return jsonb_build_object('ok', false, 'reason', 'period_invalid'); end if;
  if p_scope not in ('global','friends','league') then return jsonb_build_object('ok', false, 'reason', 'scope_invalid'); end if;
  if p_scope = 'league' and public.league_role(p_league, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  v_start := public.period_start(p_period, v_date);

  -- Global boards: read the stored ranks (one ranking pass after each settlement) instead of ranking the
  -- whole population on every request. Falls back to the exact live ranking below if the stored ranks are
  -- missing, or out of date for more than 30 seconds.
  if p_scope = 'global' then
    select * into v_state from public.leaderboard_rank_state where period_type = p_period and period_start = v_start;
    if found and (not v_state.dirty or v_state.refreshed_at > now() - interval '30 seconds') then
      select coalesce(jsonb_agg(x.j order by x.rank, x.dn, x.uid), '[]'::jsonb) into v_rows from (
        select e.rank, p.display_name as dn, e.user_id as uid, jsonb_build_object(
          'rank', e.rank, 'username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
          'points', e.points, 'graded', e.graded, 'correct', e.correct,
          'accuracy', case when e.graded >= 20 then round(e.correct::numeric / e.graded, 4) end,
          'streak', coalesce(s.current_streak, 0), 'movement', case when e.prev_rank is not null then e.prev_rank - e.rank end,
          'isSelf', e.user_id = v_uid) as j
          from public.leaderboard_entries e
          join public.profiles p on p.id = e.user_id and p.deleted_at is null
          left join public.user_stats s on s.user_id = e.user_id
         where e.period_type = p_period and e.period_start = v_start and e.rank is not null
         order by e.rank, p.display_name, e.user_id limit v_limit) x;
      select jsonb_build_object(
          'rank', e.rank, 'username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
          'points', e.points, 'graded', e.graded, 'correct', e.correct,
          'accuracy', case when e.graded >= 20 then round(e.correct::numeric / e.graded, 4) end,
          'streak', coalesce(s.current_streak, 0), 'movement', case when e.prev_rank is not null then e.prev_rank - e.rank end,
          'isSelf', true) into v_me
        from public.leaderboard_entries e join public.profiles p on p.id = e.user_id
        left join public.user_stats s on s.user_id = e.user_id
       where e.user_id = v_uid and e.period_type = p_period and e.period_start = v_start and e.rank is not null;
      return jsonb_build_object('ok', true, 'scope', p_scope, 'period', p_period,
        'periodStart', v_start, 'periodEnd', public.period_end(p_period, v_start),
        'rows', v_rows, 'me', v_me, 'total', v_state.total);
    end if;
  end if;

  with members as (
    select p.id as user_id from public.profiles p
     where p_scope = 'global' and p.deleted_at is null and p.show_on_leaderboards
       and exists (select 1 from public.leaderboard_entries e where e.user_id = p.id and e.period_type = p_period and e.period_start = v_start)
    union
    select v_uid where p_scope = 'friends'
    union
    select case when f.user_a = v_uid then f.user_b else f.user_a end from public.friendships f
     where p_scope = 'friends' and v_uid in (f.user_a, f.user_b)
    union
    select m.user_id from public.league_members m where p_scope = 'league' and m.league_id = p_league
  ), board as (
    select m.user_id, p.username, p.display_name, p.avatar_color,
           coalesce(e.points, 0) as points, coalesce(e.graded, 0) as graded, coalesce(e.correct, 0) as correct,
           coalesce(s.current_streak, 0) as streak,
           coalesce(e.points, 0) - case when p_period <> 'day' and v_today between v_start and public.period_end(p_period, v_start)
                                        then coalesce(d.points, 0) else 0 end as before_today
      from members m
      join public.profiles p on p.id = m.user_id and p.deleted_at is null
      left join public.leaderboard_entries e on e.user_id = m.user_id and e.period_type = p_period and e.period_start = v_start
      left join public.leaderboard_entries d on d.user_id = m.user_id and d.period_type = 'day' and d.period_start = v_today
      left join public.user_stats s on s.user_id = m.user_id
  ), ranked as (
    select b.*, rank() over (order by points desc) as rank,
           case when p_period <> 'day' and v_today between v_start and public.period_end(p_period, v_start)
                then rank() over (order by before_today desc) end as prev_rank,
           row_number() over (order by points desc, display_name, user_id) as pos
      from board b
  ), shaped as (
    select pos, user_id, jsonb_build_object(
      'rank', rank, 'username', username, 'displayName', display_name, 'avatarColor', avatar_color,
      'points', points, 'graded', graded, 'correct', correct,
      'accuracy', case when graded >= 20 then round(correct::numeric / graded, 4) end,
      'streak', streak, 'movement', case when prev_rank is not null then prev_rank - rank end,
      'isSelf', user_id = v_uid) as j
      from ranked
  )
  select coalesce(jsonb_agg(j order by pos) filter (where pos <= v_limit), '[]'::jsonb),
         (array_agg(j) filter (where user_id = v_uid))[1],
         count(*)::int
    into v_rows, v_me, v_total
    from shaped;

  return jsonb_build_object('ok', true, 'scope', p_scope, 'period', p_period,
    'periodStart', v_start, 'periodEnd', public.period_end(p_period, v_start),
    'rows', v_rows, 'me', v_me, 'total', v_total);
end $$;


-- ───────── Game recaps at scale ─────────
-- The 10,000-fan load test spent minutes ending one game: each fan's friends list checked every other fan
-- (N² friendship lookups), and each fan scanned the whole awards list (thousands of ties on HR Hunter).
-- Both are now single joins. Same output.
create or replace function public.build_game_recaps(p_game uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_awards jsonb;
begin
  create temporary table if not exists _recap_players (user_id uuid primary key, points int, correct int, missed int, voids int, graded int,
    hr int, streak int, rnk int, mid_rnk int, best jsonb, worst jsonb, perfect jsonb, first100 int) on commit drop;
  truncate _recap_players;

  insert into _recap_players (user_id, points, correct, missed, voids, graded, hr)
  select pr.user_id,
         coalesce((select sum(t.points) from public.point_transactions t where t.user_id = pr.user_id and t.game_id = p_game), 0),
         count(*) filter (where pr.status = 'won'), count(*) filter (where pr.status = 'lost'), count(*) filter (where pr.status = 'void'),
         count(*) filter (where pr.status in ('won','lost')), count(*) filter (where pr.status = 'won' and pr.outcome = 'HOME_RUN')
    from public.predictions pr
   where pr.game_id = p_game and pr.graded_at is not null and not (pr.status = 'void' and pr.void_reason in ('batter_changed','cancelled'))
   group by pr.user_id;

  -- Longest in-game streak (voids don't break it).
  update _recap_players r set streak = coalesce(s.best, 0) from (
    select user_id, max(n) best from (
      select user_id, count(*) n from (
        select pr.user_id, pr.status,
               row_number() over (partition by pr.user_id order by ab.at_bat_index)
             - row_number() over (partition by pr.user_id, pr.status order by ab.at_bat_index) grp
          from public.predictions pr join public.at_bats ab on ab.id = pr.at_bat_id
         where pr.game_id = p_game and pr.status in ('won','lost')) x
      where status = 'won' group by user_id, grp) y group by user_id) s
   where s.user_id = r.user_id;
  update _recap_players set streak = coalesce(streak, 0);

  -- Final rank, and rank after 5 innings (for the comeback award).
  update _recap_players r set rnk = x.rnk from (select user_id, rank() over (order by points desc)::int rnk from _recap_players) x where x.user_id = r.user_id;
  update _recap_players r set mid_rnk = x.rnk from (
    select p.user_id, rank() over (order by coalesce(m.pts, 0) desc)::int rnk from _recap_players p
      left join (select t.user_id, sum(t.points) pts from public.point_transactions t
                   join public.predictions pr on pr.id = t.prediction_id join public.at_bats ab on ab.id = pr.at_bat_id
                  where t.game_id = p_game and ab.inning <= 5 group by t.user_id) m on m.user_id = p.user_id) x
   where x.user_id = r.user_id;

  -- Best pick (biggest payout) and worst miss (the likeliest-looking call that missed).
  update _recap_players r set best = (
    select jsonb_build_object('outcome', pr.outcome, 'points', pr.points_awarded, 'batter', pl.full_name, 'inning', ab.inning, 'half', ab.half)
      from public.predictions pr join public.at_bats ab on ab.id = pr.at_bat_id left join public.players pl on pl.id = ab.batter_id
     where pr.game_id = p_game and pr.user_id = r.user_id and pr.status = 'won' order by pr.points_awarded desc, ab.at_bat_index limit 1),
   worst = (
    select jsonb_build_object('outcome', pr.outcome, 'actual', ab.outcome, 'pointsIfCorrect', pr.points_if_correct, 'batter', pl.full_name, 'inning', ab.inning, 'half', ab.half)
      from public.predictions pr join public.at_bats ab on ab.id = pr.at_bat_id left join public.players pl on pl.id = ab.batter_id
     where pr.game_id = p_game and pr.user_id = r.user_id and pr.status = 'lost' order by pr.points_if_correct, ab.at_bat_index limit 1);

  -- Perfect inning: every settled at-bat of a half-inning called right, at least 3.
  update _recap_players r set perfect = (
    select jsonb_build_object('inning', h.inning, 'half', h.half, 'atBats', h.n)
      from (select ab.inning, ab.half, count(*) n,
                   count(*) filter (where exists (select 1 from public.predictions pr where pr.at_bat_id = ab.id and pr.user_id = r.user_id and pr.status = 'won')) won
              from public.at_bats ab where ab.game_id = p_game and ab.state = 'SETTLED' group by ab.inning, ab.half) h
     where h.n >= 3 and h.won = h.n order by h.inning, h.half desc limit 1);

  -- First to 100 points in this game: the at-bat where each fan crossed 100 (same at-bat = a tie).
  update _recap_players r set first100 = x.ab from (
    select user_id, min(ab) ab from (
      select t.user_id, ab.at_bat_index ab, sum(t.points) over (partition by t.user_id order by t.id) run
        from public.point_transactions t join public.predictions pr on pr.id = t.prediction_id join public.at_bats ab on ab.id = pr.at_bat_id
       where t.game_id = p_game) c
     where run >= 100 group by user_id) x
   where x.user_id = r.user_id;

  -- Awards (ties share). Each needs something real: points, 5+ graded picks, a 3+ streak, a 2-place climb with 3+ players.
  with a as (
    select user_id, 'game_champion' award from _recap_players where rnk = 1 and points > 0
    union all
    select user_id, 'highest_accuracy' from _recap_players where graded >= 5
      and correct::numeric / graded = (select max(correct::numeric / graded) from _recap_players where graded >= 5) and correct > 0
    union all
    select user_id, 'hr_hunter' from _recap_players where hr >= 1 and hr = (select max(hr) from _recap_players)
    union all
    select user_id, 'longest_streak' from _recap_players where streak >= 3 and streak = (select max(streak) from _recap_players)
    union all
    select user_id, 'biggest_comeback' from _recap_players where (select count(*) from _recap_players) >= 3 and mid_rnk - rnk >= 2
      and mid_rnk - rnk = (select max(mid_rnk - rnk) from _recap_players)
    union all
    select user_id, 'first_to_100' from _recap_players where first100 = (select min(first100) from _recap_players)
    union all
    select user_id, 'perfect_inning' from _recap_players where perfect is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object('userId', user_id, 'award', award)), '[]'::jsonb) into v_awards from a;

  insert into public.game_recaps (user_id, game_id, data)
  select r.user_id, p_game, jsonb_build_object(
      'points', r.points, 'correct', r.correct, 'missed', r.missed, 'voids', r.voids,
      'accuracy', case when r.graded > 0 then round(100.0 * r.correct / r.graded) end,
      'longestStreak', r.streak, 'rank', r.rnk, 'players', (select count(*) from _recap_players),
      'best', r.best, 'worst', r.worst, 'perfectInning', r.perfect,
      'awards', coalesce(aw.list, '[]'::jsonb),
      'friends', coalesce(fr.list, '[]'::jsonb),
      'game', (select jsonb_build_object('away', ta.abbreviation, 'home', th.abbreviation, 'awayScore', g.away_score, 'homeScore', g.home_score, 'date', g.official_date)
                 from public.games g join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id where g.id = p_game))
    from _recap_players r
    left join (select (e->>'userId')::uuid as user_id, jsonb_agg(e->>'award') as list
                 from jsonb_array_elements(v_awards) e group by 1) aw on aw.user_id = r.user_id
    left join (select x.me, jsonb_agg(jsonb_build_object('displayName', p.display_name, 'username', p.username, 'avatarColor', p.avatar_color, 'points', o.points) order by o.points desc) as list
                 from (select f.user_a as me, f.user_b as friend from public.friendships f union all select f.user_b, f.user_a from public.friendships f) x
                 join _recap_players me on me.user_id = x.me
                 join _recap_players o on o.user_id = x.friend
                 join public.profiles p on p.id = o.user_id and p.deleted_at is null
                group by x.me) fr on fr.me = r.user_id
  on conflict (user_id, game_id) do update set data = excluded.data, updated_at = now();
  return v_awards;
end $$;
