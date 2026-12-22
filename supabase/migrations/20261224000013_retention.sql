-- Phase 7: achievements, daily challenges, game recaps (with awards), analytics, monthly competitions.
-- Nothing here creates points: points still come only from graded picks in the ledger.
-- Achievements and challenges are badges and bragging rights.

-- ───────────────────────── plumbing ─────────────────────────
create or replace function public.notification_types() returns text[]
language sql immutable as $$
  select array['favorite_team_starting','game_results','friend_passed_you','friend_request','friend_accepted',
               'party_invite','streak_milestone','competition_won','scoring_correction','achievement','challenge_complete']
$$;
create or replace function public.notification_default(p_type text, p_channel text) returns boolean
language sql immutable as $$
  select case p_channel
    when 'in_app' then true
    when 'push' then p_type not in ('game_results','friend_passed_you','challenge_complete')
    else false end
$$;

alter table public.activity drop constraint activity_type_check;
alter table public.activity add constraint activity_type_check
  check (type in ('big_call','streak','competition_won','joined_league','party_won','achievement'));

alter table public.competitions drop constraint competitions_period_type_check;
alter table public.competitions add constraint competitions_period_type_check check (period_type in ('day','week','month','season'));

-- ───────────────────────── achievements ─────────────────────────
create table public.achievement_defs (
  code text primary key,
  name text not null,
  description text not null,
  icon text not null,
  sort int not null
);
insert into public.achievement_defs (code, name, description, icon, sort) values
  ('first_prediction', 'First Call', 'Make your first prediction.', '⚾', 10),
  ('first_correct', 'On the Board', 'Get your first call right.', '✅', 20),
  ('first_hr_call', 'Called the Shot', 'Correctly call a home run.', '💥', 30),
  ('correct_10', 'Double Digits', 'Get 10 calls right.', '🔟', 40),
  ('correct_100', 'Century Club', 'Get 100 calls right.', '💯', 50),
  ('streak_5', 'Heating Up', '5 correct calls in a row.', '🔥', 60),
  ('streak_10', 'On Fire', '10 correct calls in a row.', '☄️', 70),
  ('perfect_inning', 'Perfect Inning', 'Call every at-bat of a half-inning right (at least 3).', '💎', 80),
  ('points_500', '500 Club', 'Earn 500 points.', '🥉', 90),
  ('points_1000', 'Four Figures', 'Earn 1,000 points.', '🥈', 100),
  ('hr_hunter', 'Home Run Hunter', 'Correctly call 3 home runs.', '🎯', 110),
  ('comeback_king', 'Comeback King', 'Win the Biggest Comeback award in a game.', '👑', 120),
  ('daily_champion', 'Daily Champion', 'Win a daily competition.', '📅', 130),
  ('weekly_champion', 'Weekly Champion', 'Win a weekly competition.', '🗓️', 140),
  ('league_champion', 'League Champion', 'Win any competition in one of your leagues.', '🏆', 150),
  ('season_champion', 'Season Champion', 'Win the season championship.', '🏅', 160);

create table public.user_achievements (
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null references public.achievement_defs(code),
  earned_at timestamptz not null default now(),
  data jsonb not null default '{}',
  primary key (user_id, code)
);

-- Award once. Returns true only the first time (so notifications and feed items happen once).
create or replace function public.award_achievement(p_user uuid, p_code text, p_data jsonb default '{}') returns boolean
language plpgsql security definer set search_path = public as $$
declare v_def public.achievement_defs;
begin
  insert into public.user_achievements (user_id, code, data) values (p_user, p_code, coalesce(p_data, '{}'))
  on conflict do nothing;
  if not found then return false; end if;
  select * into v_def from public.achievement_defs where code = p_code;
  perform public.notify(p_user, 'achievement', v_def.icon || ' Achievement: ' || v_def.name, v_def.description,
    jsonb_build_object('code', p_code), 'ach:' || p_code);
  perform public.add_activity(p_user, 'achievement', null, jsonb_build_object('code', p_code, 'name', v_def.name, 'icon', v_def.icon), 'ach:' || p_code);
  return true;
end $$;
revoke all on function public.award_achievement(uuid, text, jsonb) from public, anon, authenticated;

-- First Call: the moment the first pick is saved.
create or replace function public.predictions_first_call() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.user_achievements where user_id = new.user_id and code = 'first_prediction') then
    perform public.award_achievement(new.user_id, 'first_prediction');
  end if;
  return null;
end $$;
create trigger predictions_first_call after insert on public.predictions for each row execute function public.predictions_first_call();

-- Stat-based achievements, from the stats row and the ledger (the worker calls this after settlement).
create or replace function public.check_achievements(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_s public.user_stats; v_points bigint; v_hr int;
begin
  select * into v_s from public.user_stats where user_id = p_user;
  if not found then return; end if;
  select coalesce(sum(points), 0) into v_points from public.point_transactions where user_id = p_user;
  select count(*) into v_hr from public.predictions where user_id = p_user and status = 'won' and outcome = 'HOME_RUN';
  if v_s.correct >= 1 then perform public.award_achievement(p_user, 'first_correct'); end if;
  if v_s.correct >= 10 then perform public.award_achievement(p_user, 'correct_10'); end if;
  if v_s.correct >= 100 then perform public.award_achievement(p_user, 'correct_100'); end if;
  if v_s.longest_streak >= 5 then perform public.award_achievement(p_user, 'streak_5'); end if;
  if v_s.longest_streak >= 10 then perform public.award_achievement(p_user, 'streak_10'); end if;
  if v_points >= 500 then perform public.award_achievement(p_user, 'points_500'); end if;
  if v_points >= 1000 then perform public.award_achievement(p_user, 'points_1000'); end if;
  if v_hr >= 1 then perform public.award_achievement(p_user, 'first_hr_call'); end if;
  if v_hr >= 3 then perform public.award_achievement(p_user, 'hr_hunter'); end if;
end $$;
revoke all on function public.check_achievements(uuid) from public, anon, authenticated;

create or replace function public.get_achievements(p_username text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_target uuid;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  v_target := case when p_username is null then v_uid else public.user_by_username(p_username) end;
  if v_target is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  -- Someone else's badges follow their profile privacy (same rule as their stats).
  if v_target <> v_uid and not exists (
       select 1 from public.profiles p where p.id = v_target and p.deleted_at is null
          and not public.is_blocked_either(v_uid, v_target)
          and (p.profile_visibility = 'public' or (p.profile_visibility = 'friends' and public.are_friends(v_uid, v_target)))) then
    return jsonb_build_object('ok', false, 'reason', 'private');
  end if;
  return jsonb_build_object('ok', true, 'earned', (select count(*) from public.user_achievements where user_id = v_target),
    'achievements', (select jsonb_agg(jsonb_build_object('code', d.code, 'name', d.name, 'description', d.description, 'icon', d.icon,
                       'earnedAt', ua.earned_at) order by ua.earned_at is null, d.sort)
                     from public.achievement_defs d left join public.user_achievements ua on ua.code = d.code and ua.user_id = v_target));
end $$;

-- ───────────────────────── daily challenges ─────────────────────────
create table public.challenge_defs (
  code text primary key,
  title text not null,
  target int not null
);
insert into public.challenge_defs (code, title, target) values
  ('make_5_picks', 'Make 5 picks', 5),
  ('three_in_a_row', 'Get 3 right in a row', 3),
  ('call_hr', 'Correctly call a home run', 1),
  ('earn_100', 'Earn 100 points', 100),
  ('play_3_games', 'Pick in 3 different games', 3),
  ('beat_a_friend', 'Outscore a friend in a game you both played', 1);

create table public.user_challenges (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  code text not null references public.challenge_defs(code),
  completed_at timestamptz not null default now(),
  primary key (user_id, day, code)
);

-- Three a day, the same three all day, different fans get different mixes.
-- "Call a home run" is hard, so it only shows up with two easier ones.
create or replace function public.daily_challenge_codes(p_user uuid, p_day date) returns text[]
language sql stable as $$
  select array_agg(code order by md5(p_user::text || p_day::text || code))
    from (select code from public.challenge_defs order by md5(p_user::text || p_day::text || code) limit 3) x
$$;

-- Progress on one day's challenges, computed from picks and the ledger (official game date, Eastern).
create or replace function public.challenge_progress(p_user uuid, p_day date) returns jsonb
language sql stable security definer set search_path = public as $$
  with picks as (
    select pr.*, ab.at_bat_index from public.predictions pr
      join public.games g on g.id = pr.game_id and g.official_date = p_day
      join public.at_bats ab on ab.id = pr.at_bat_id
     where pr.user_id = p_user and not (pr.status = 'void' and pr.void_reason in ('batter_changed','cancelled'))
  ), graded as (
    select status, row_number() over (order by graded_at, at_bat_index) - row_number() over (partition by status order by graded_at, at_bat_index) as grp
      from picks where status in ('won','lost')
  ), game_pts as (
    select pr.game_id, coalesce(sum(t.points), 0) as pts from public.predictions pr
      left join public.point_transactions t on t.prediction_id = pr.id
     where pr.user_id = p_user and pr.status in ('won','lost') group by pr.game_id
  ), vals as (
    select
      (select count(*) from picks) as make_5_picks,
      coalesce((select max(n) from (select count(*) n from graded where status = 'won' group by grp) s), 0) as three_in_a_row,
      (select count(*) from picks where status = 'won' and outcome = 'HOME_RUN') as call_hr,
      coalesce((select points from public.leaderboard_entries where user_id = p_user and period_type = 'day' and period_start = p_day), 0) as earn_100,
      (select count(distinct game_id) from picks) as play_3_games,
      (select count(*) from game_pts mine join public.games g on g.id = mine.game_id and g.official_date = p_day and g.status = 'final'
        where exists (select 1 from public.friendships f
                        join public.predictions fp on fp.user_id = case when f.user_a = p_user then f.user_b else f.user_a end
                                                   and fp.game_id = g.id and fp.status in ('won','lost')
                       where p_user in (f.user_a, f.user_b)
                         and mine.pts > coalesce((select sum(t.points) from public.point_transactions t where t.user_id = fp.user_id and t.game_id = g.id), 0))) as beat_a_friend
  )
  select jsonb_agg(jsonb_build_object('code', d.code, 'title', d.title, 'target', d.target,
           'progress', least(v.val, d.target), 'done', v.val >= d.target) order by array_position(public.daily_challenge_codes(p_user, p_day), d.code))
    from public.challenge_defs d
    join lateral (select (to_jsonb(vals) ->> d.code)::int as val from vals) v on true
   where d.code = any(public.daily_challenge_codes(p_user, p_day))
$$;
revoke all on function public.challenge_progress(uuid, date) from public, anon, authenticated;

-- Record newly completed challenges (worker: after settlement and at game end). Notifies once each.
create or replace function public.refresh_challenges(p_user uuid, p_day date) returns int
language plpgsql security definer set search_path = public as $$
declare v_c jsonb; v_new int := 0;
begin
  for v_c in select * from jsonb_array_elements(coalesce(public.challenge_progress(p_user, p_day), '[]'::jsonb)) loop
    if (v_c->>'done')::boolean then
      insert into public.user_challenges (user_id, day, code) values (p_user, p_day, v_c->>'code') on conflict do nothing;
      if found then
        v_new := v_new + 1;
        perform public.notify(p_user, 'challenge_complete', '✅ Challenge done: ' || (v_c->>'title'),
          case when (select count(*) from public.user_challenges where user_id = p_user and day = p_day) >= 3
               then 'All 3 of today''s challenges complete. Nice work.' else 'Keep going: new challenges every day.' end,
          jsonb_build_object('code', v_c->>'code', 'day', p_day), 'chal:' || p_day || ':' || (v_c->>'code'));
      end if;
    end if;
  end loop;
  return v_new;
end $$;
revoke all on function public.refresh_challenges(uuid, date) from public, anon, authenticated;

create or replace function public.get_my_challenges() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_day date := public.today_et();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true, 'day', v_day, 'challenges', public.challenge_progress(v_uid, v_day),
    -- Days in a row (ending today or yesterday) with all three done.
    'perfectDays', (with d as (select day from public.user_challenges where user_id = v_uid group by day having count(*) >= 3),
                         s as (select day, day - (row_number() over (order by day))::int as grp from d)
                    select coalesce(max(n), 0) from (select count(*) n, max(day) last from s group by grp) x where last between v_day - 1 and v_day));
end $$;

-- ───────────────────────── game recaps ─────────────────────────
create table public.game_recaps (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

-- Build (or rebuild after a scoring change) every player's recap for a game. Returns the awards
-- handed out so the caller can turn them into achievements. Awards are across everyone who played.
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
      'awards', coalesce((select jsonb_agg(e->>'award') from jsonb_array_elements(v_awards) e where (e->>'userId')::uuid = r.user_id), '[]'::jsonb),
      'friends', coalesce((select jsonb_agg(jsonb_build_object('displayName', p.display_name, 'username', p.username, 'avatarColor', p.avatar_color, 'points', o.points) order by o.points desc)
                  from _recap_players o join public.profiles p on p.id = o.user_id and p.deleted_at is null
                 where o.user_id <> r.user_id and public.are_friends(r.user_id, o.user_id)), '[]'::jsonb),
      'game', (select jsonb_build_object('away', ta.abbreviation, 'home', th.abbreviation, 'awayScore', g.away_score, 'homeScore', g.home_score, 'date', g.official_date)
                 from public.games g join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id where g.id = p_game))
    from _recap_players r
  on conflict (user_id, game_id) do update set data = excluded.data, updated_at = now();
  return v_awards;
end $$;
revoke all on function public.build_game_recaps(uuid) from public, anon, authenticated;

create or replace function public.get_game_recap(p_game uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('ok', true, 'recap', data, 'updatedAt', updated_at) from public.game_recaps where user_id = auth.uid() and game_id = p_game),
                  jsonb_build_object('ok', false, 'reason', 'not_found'));
$$;

-- Game end now builds recaps first, then the results notification points at it,
-- then awards turn into achievements, then challenges are checked.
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
  for v_u in select user_id from public.game_recaps where game_id = p_game loop
    perform public.refresh_challenges(v_u, v_day);
  end loop;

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
revoke all on function public.on_game_final(uuid) from public, anon, authenticated;

-- ───────────────────────── analytics ─────────────────────────
-- Your picks, filtered by outcome / team / batter / pitcher / game / dates. Percentages are hidden
-- when the sample is too small to mean anything (20 overall, 10 per outcome).
create or replace function public.my_analytics(p_filters jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); f jsonb := coalesce(p_filters, '{}'); v jsonb;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if char_length(coalesce(f->>'batter', '')) > 60 or char_length(coalesce(f->>'pitcher', '')) > 60 then return jsonb_build_object('ok', false, 'reason', 'filter_invalid'); end if;
  with base as (
    select pr.id, pr.game_id, pr.outcome, pr.status, pr.graded_at, ab.at_bat_index, g.official_date as d,
           ta.abbreviation as away, th.abbreviation as home,
           coalesce((select sum(t.points) from public.point_transactions t where t.prediction_id = pr.id), 0)::int as pts
      from public.predictions pr
      join public.at_bats ab on ab.id = pr.at_bat_id
      join public.games g on g.id = pr.game_id
      join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id
      left join public.players b on b.id = ab.batter_id left join public.players pi on pi.id = ab.pitcher_id
     where pr.user_id = v_uid and pr.status in ('won','lost','void') and not (pr.status = 'void' and pr.void_reason in ('batter_changed','cancelled'))
       and (f->>'outcome' is null or pr.outcome::text = f->>'outcome')
       and (f->>'team' is null or upper(f->>'team') in (ta.abbreviation, th.abbreviation))
       and (f->>'batter' is null or b.full_name ilike '%' || (f->>'batter') || '%')
       and (f->>'pitcher' is null or pi.full_name ilike '%' || (f->>'pitcher') || '%')
       and (f->>'game' is null or pr.game_id::text = f->>'game')
       and (f->>'from' is null or g.official_date >= (f->>'from')::date)
       and (f->>'to' is null or g.official_date <= (f->>'to')::date)
  ), graded as (select * from base where status in ('won','lost')),
  streaks as (
    select count(*) n from (select status, row_number() over (order by d, graded_at, at_bat_index) - row_number() over (partition by status order by d, graded_at, at_bat_index) grp from graded) x
     where status = 'won' group by grp
  ), games as (select game_id, min(d) d, min(away) away, min(home) home, sum(pts) pts from base group by game_id),
  weeks as (select date_trunc('week', d)::date wk, sum(pts) pts from base group by 1),
  months as (select date_trunc('month', d)::date mo, sum(pts) pts from base group by 1)
  select jsonb_build_object(
    'summary', jsonb_build_object(
      'picks', (select count(*) from base), 'graded', (select count(*) from graded), 'correct', (select count(*) from graded where status = 'won'),
      'voids', (select count(*) from base where status = 'void'), 'points', (select coalesce(sum(pts), 0) from base),
      'accuracy', case when (select count(*) from graded) >= 20 then round(100.0 * (select count(*) from graded where status = 'won') / (select count(*) from graded), 1) end,
      'games', (select count(*) from games),
      'avgPerGame', case when (select count(*) from games) > 0 then round((select sum(pts) from games)::numeric / (select count(*) from games), 1) end,
      'longestStreak', coalesce((select max(n) from streaks), 0),
      'bestGame', (select jsonb_build_object('gameId', game_id, 'date', d, 'away', away, 'home', home, 'points', pts) from games where pts > 0 order by pts desc, d desc limit 1),
      'bestWeek', (select jsonb_build_object('start', wk, 'points', pts) from weeks where pts > 0 order by pts desc, wk desc limit 1),
      'bestMonth', (select jsonb_build_object('start', mo, 'points', pts) from months where pts > 0 order by pts desc, mo desc limit 1)),
    'byOutcome', (select jsonb_agg(jsonb_build_object('outcome', o, 'picks', n, 'correct', c, 'accuracy', case when n >= 10 then round(100.0 * c / n, 1) end) order by ord)
                  from (select x.o, x.ord, count(g.id) n, count(g.id) filter (where g.status = 'won') c
                          from unnest(array['STRIKEOUT','WALK','IN_PLAY_OUT','HIT','HOME_RUN']) with ordinality x(o, ord)
                          left join graded g on g.outcome::text = x.o group by x.o, x.ord) s),
    'series', coalesce((select jsonb_agg(jsonb_build_object('date', d, 'points', pts, 'graded', n, 'correct', c) order by d)
                        from (select d, sum(pts)::int pts, count(*) filter (where status in ('won','lost')) n, count(*) filter (where status = 'won') c
                                from base group by d order by d desc limit 90) s), '[]'::jsonb),
    'teams', coalesce((select jsonb_agg(distinct t order by t) from public.predictions pr join public.games g on g.id = pr.game_id
                        join public.teams tm on tm.id in (g.away_team_id, g.home_team_id) cross join lateral (select tm.abbreviation t) z
                       where pr.user_id = v_uid), '[]'::jsonb)
  ) into v;
  return jsonb_build_object('ok', true) || v;
end $$;

-- ───────────────────────── share cards: achievements, recaps ─────────────────────────
alter table public.share_cards drop constraint share_cards_kind_check;
alter table public.share_cards add constraint share_cards_kind_check check (kind in ('call','game','streak','season','achievement'));

create or replace function public.create_share_card(p_kind text, p_ref text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_data jsonb; v_id text; v_ref text := p_ref; v_name text; v_game uuid;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  select coalesce(display_name, 'A fan') into v_name from public.profiles where id = v_uid and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;

  if p_kind = 'call' then
    select jsonb_build_object('outcome', pr.outcome, 'points', pr.points_awarded, 'batter', b.full_name, 'pitcher', pi.full_name,
             'inning', ab.inning, 'half', ab.half, 'away', ta.abbreviation, 'home', th.abbreviation, 'date', g.official_date)
      into v_data
      from public.predictions pr join public.at_bats ab on ab.id = pr.at_bat_id join public.games g on g.id = pr.game_id
      join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id
      left join public.players b on b.id = ab.batter_id left join public.players pi on pi.id = ab.pitcher_id
     where pr.id::text = p_ref and pr.user_id = v_uid and pr.status = 'won';
  elsif p_kind = 'game' then
    select x.id into v_game from public.games x where x.id::text = p_ref;
    select jsonb_build_object('away', ta.abbreviation, 'home', th.abbreviation, 'awayScore', g.away_score, 'homeScore', g.home_score,
             'final', g.status = 'final', 'date', g.official_date,
             'points', coalesce((select sum(t.points) from public.point_transactions t where t.user_id = v_uid and t.game_id = g.id), 0),
             'correct', (select count(*) from public.predictions p where p.user_id = v_uid and p.game_id = g.id and p.status = 'won'),
             'graded', (select count(*) from public.predictions p where p.user_id = v_uid and p.game_id = g.id and p.status in ('won','lost')),
             'awards', coalesce((select r.data->'awards' from public.game_recaps r where r.user_id = v_uid and r.game_id = g.id), '[]'::jsonb),
             'rank', (select r.data->'rank' from public.game_recaps r where r.user_id = v_uid and r.game_id = g.id),
             'players', (select r.data->'players' from public.game_recaps r where r.user_id = v_uid and r.game_id = g.id))
      into v_data
      from public.games g join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id
     where g.id = v_game and exists (select 1 from public.predictions p where p.user_id = v_uid and p.game_id = g.id and p.status in ('won','lost'));
  elsif p_kind = 'streak' then
    v_ref := null;
    select jsonb_build_object('current', current_streak, 'longest', longest_streak) into v_data
      from public.user_stats where user_id = v_uid and greatest(current_streak, longest_streak) >= 3;
  elsif p_kind = 'season' then
    v_ref := null;
    select jsonb_build_object('season', extract(year from e.period_start)::int, 'points', e.points, 'correct', e.correct, 'graded', e.graded,
             'rank', (select count(*) + 1 from public.leaderboard_entries o join public.profiles op on op.id = o.user_id
                       where o.period_type = 'season' and o.period_start = e.period_start and o.points > e.points
                         and op.show_on_leaderboards and op.deleted_at is null),
             'of', (select count(*) from public.leaderboard_entries o join public.profiles op on op.id = o.user_id
                     where o.period_type = 'season' and o.period_start = e.period_start and op.show_on_leaderboards and op.deleted_at is null))
      into v_data
      from public.leaderboard_entries e where e.user_id = v_uid and e.period_type = 'season' and e.period_start = public.period_start('season', public.today_et());
  elsif p_kind = 'achievement' then
    select jsonb_build_object('code', d.code, 'achievement', d.name, 'description', d.description, 'icon', d.icon, 'earnedAt', ua.earned_at::date)
      into v_data from public.user_achievements ua join public.achievement_defs d on d.code = ua.code
     where ua.user_id = v_uid and ua.code = p_ref;
  else
    return jsonb_build_object('ok', false, 'reason', 'kind_invalid');
  end if;
  if v_data is null then return jsonb_build_object('ok', false, 'reason', 'nothing_to_share'); end if;
  if not public.hit_rate_limit(v_uid, 'share_card', 60, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  v_data := v_data || jsonb_build_object('name', v_name);
  insert into public.share_cards (id, user_id, kind, ref, data) values (public.new_card_id(), v_uid, p_kind, v_ref, v_data)
  on conflict (user_id, kind, coalesce(ref, '')) do update
    set data = case when excluded.kind in ('streak','season','game') then excluded.data else public.share_cards.data end, created_at = now()
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- ───────────────────────── security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['achievement_defs','user_achievements','challenge_defs','user_challenges','game_recaps'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end $$;
create policy achievement_defs_read on public.achievement_defs for select to anon, authenticated using (true);
create policy challenge_defs_read on public.challenge_defs for select to anon, authenticated using (true);
create policy user_achievements_own on public.user_achievements for select to authenticated using (user_id = auth.uid());
create policy user_challenges_own on public.user_challenges for select to authenticated using (user_id = auth.uid());
create policy game_recaps_own on public.game_recaps for select to authenticated using (user_id = auth.uid());
revoke all on function public.daily_challenge_codes(uuid, date) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array['get_achievements(text)', 'get_my_challenges()', 'get_game_recap(uuid)', 'my_analytics(jsonb)', 'create_share_card(text, text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
