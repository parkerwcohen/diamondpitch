-- Phase 8: security review fixes and admin tools.

-- ───────── Security review fixes ─────────
-- Profiles were readable row by row by any signed-in user, which exposed a private fan's favorite team and
-- settings. The app reads only your own row; everything else goes through checked functions.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read_own on public.profiles for select to authenticated using (id = auth.uid());

-- Trigger functions were callable by clients (harmless, since they only run as triggers, but not needed).
revoke execute on function public.handle_new_user(), public.notifications_apply_prefs(), public.notifications_queue_push(),
  public.predictions_first_call(), public.forbid_mutation(), public.set_updated_at() from public, anon, authenticated;

-- Rate limits on the heaviest read (stats) and on blocking.
create or replace function public.my_analytics(p_filters jsonb default '{}') returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); f jsonb := coalesce(p_filters, '{}'); v jsonb;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'analytics', 30, interval '1 minute') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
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

create or replace function public.block_user(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid := public.user_by_username(p_username);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'block', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  if v_other is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_other = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  insert into public.blocks (blocker, blocked) values (v_uid, v_other) on conflict do nothing;
  delete from public.friendships where user_a = least(v_uid, v_other) and user_b = greatest(v_uid, v_other);
  update public.friend_requests set status = 'cancelled', responded_at = now()
   where status = 'pending' and ((from_user = v_uid and to_user = v_other) or (from_user = v_other and to_user = v_uid));
  return jsonb_build_object('ok', true);
end $$;

-- "account" notifications: messages from moderators (e.g. a username was reset).
create or replace function public.notification_types() returns text[]
language sql immutable as $$
  select array['favorite_team_starting','game_results','friend_passed_you','friend_request','friend_accepted',
               'party_invite','streak_milestone','competition_won','scoring_correction','achievement','challenge_complete','account']
$$;

alter table public.profiles add column if not exists suspended_until timestamptz;

-- ───────── Admins ─────────
create table public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'moderator')),
  granted_at timestamptz not null default now(),
  granted_by text not null
);
alter table public.admins enable row level security; -- no policies: only checked functions read it

create or replace function public.admin_role(p_user uuid) returns text
language sql stable security definer set search_path = public as $$ select role from public.admins where user_id = p_user $$;
revoke execute on function public.admin_role(uuid) from public, anon, authenticated;

create or replace function public.admin_log(p_actor uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}') returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log (actor, action, entity, entity_id, details) values ('admin:' || p_actor, p_action, p_entity, p_entity_id, coalesce(p_details, '{}'))
$$;
revoke execute on function public.admin_log(uuid, text, text, text, jsonb) from public, anon, authenticated;

-- Void requests: points change only in the worker (service role), which picks these up.
create table public.admin_commands (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('void_at_bat')),
  at_bat_id uuid not null references public.at_bats(id),
  reason text not null,
  requested_by uuid not null references auth.users(id),
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index admin_commands_one_pending on public.admin_commands (at_bat_id) where status = 'pending';
alter table public.admin_commands enable row level security;
alter table public.at_bats add column if not exists admin_voided boolean not null default false;

create or replace function public.get_my_admin_role() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return jsonb_build_object('ok', true, 'role', public.admin_role(auth.uid()));
end $$;

create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  return jsonb_build_object('ok', true, 'role', public.admin_role(v_uid),
    'fans', (select count(*) from public.profiles where deleted_at is null),
    'newFans24h', (select count(*) from public.profiles where deleted_at is null and created_at > now() - interval '24 hours'),
    'activeFans24h', (select count(distinct user_id) from public.predictions where picked_at > now() - interval '24 hours'),
    'picks24h', (select count(*) from public.predictions where picked_at > now() - interval '24 hours'),
    'openReports', (select count(*) from public.user_reports where status = 'open'),
    'pushBacklog', (select count(*) from public.push_outbox where status = 'pending'),
    'pendingVoids', (select count(*) from public.admin_commands where status = 'pending'),
    'liveGames', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'away', ta.abbreviation, 'home', th.abbreviation, 'inning', g.inning, 'half', g.half,
        'feedState', g.feed_state, 'pausedReason', g.paused_reason, 'lagMs', fh.lag_ms, 'errors', fh.consecutive_errors, 'lastSuccess', fh.last_success_at) order by g.scheduled_start)
      from public.games g join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id
      left join public.feed_health fh on fh.game_id = g.id where g.status in ('live', 'delayed', 'suspended')), '[]'),
    'recentActions', coalesce((select jsonb_agg(jsonb_build_object('actor', a.actor, 'action', a.action, 'entity', a.entity, 'entityId', a.entity_id, 'at', a.created_at) order by a.id desc)
      from (select * from public.audit_log order by id desc limit 15) a), '[]'));
end $$;

create or replace function public.admin_reports(p_status text default 'open', p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if p_status not in ('open', 'actioned', 'dismissed', 'reviewed') then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  return jsonb_build_object('ok', true, 'reports', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
    select r.created_at, jsonb_build_object('id', r.id, 'reason', r.reason, 'details', r.details, 'status', r.status, 'createdAt', r.created_at,
      'reporter', jsonb_build_object('id', pr.id, 'username', pr.username, 'displayName', pr.display_name),
      'reported', jsonb_build_object('id', pd.id, 'username', pd.username, 'displayName', pd.display_name, 'suspendedUntil', pd.suspended_until,
                                     'openReports', (select count(*) from public.user_reports o where o.reported = pd.id and o.status = 'open')),
      'message', case when m.id is null then null else jsonb_build_object('id', m.id, 'body', m.body, 'deleted', m.deleted_at is not null, 'at', m.created_at) end) j
    from public.user_reports r join public.profiles pr on pr.id = r.reporter join public.profiles pd on pd.id = r.reported
    left join public.party_messages m on m.id = r.message_id
    where r.status = p_status order by r.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) x), '[]'));
end $$;

create or replace function public.admin_resolve_report(p_report uuid, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if p_status not in ('actioned', 'dismissed', 'reviewed', 'open') then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  update public.user_reports set status = p_status where id = p_report;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  perform public.admin_log(v_uid, 'report_' || p_status, 'report', p_report::text, jsonb_build_object('note', left(p_note, 500)));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_delete_message(p_message uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  update public.party_messages set deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, v_uid) where id = p_message;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  perform public.admin_log(v_uid, 'delete_message', 'party_message', p_message::text);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_reset_username(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_old text; v_new text;
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  select username into v_old from public.profiles where id = p_user and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  loop
    v_new := 'fan_' || substr(md5(random()::text), 1, 8);
    exit when not exists (select 1 from public.profiles where lower(username) = v_new);
  end loop;
  update public.profiles set username = v_new, display_name = 'Fan' where id = p_user;
  perform public.notify(p_user, 'account', 'Your name was reset',
    'A moderator reset your username and display name because they broke the community rules. You can pick a new one in your profile.', '{}'::jsonb, null);
  perform public.admin_log(v_uid, 'reset_username', 'user', p_user::text, jsonb_build_object('old', v_old, 'new', v_new));
  return jsonb_build_object('ok', true, 'username', v_new);
end $$;

create or replace function public.admin_find_user(p_query text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); q text := lower(trim(coalesce(p_query, '')));
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if char_length(q) < 2 or char_length(q) > 60 then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  return jsonb_build_object('ok', true, 'users', coalesce((select jsonb_agg(x.j) from (
    select jsonb_build_object('id', p.id, 'username', p.username, 'displayName', p.display_name, 'createdAt', p.created_at,
      'suspendedUntil', p.suspended_until, 'role', public.admin_role(p.id),
      'points', (select coalesce(sum(points), 0) from public.point_transactions t where t.user_id = p.id),
      'picks', (select count(*) from public.predictions pr where pr.user_id = p.id),
      'reportsAgainst', (select count(*) from public.user_reports r where r.reported = p.id)) j
    from public.profiles p
    where p.deleted_at is null and (lower(p.username) like q || '%' or lower(p.display_name) like '%' || q || '%' or p.id::text = q)
    order by lower(p.username) = q desc, p.username limit 20) x), '[]'));
end $$;

-- Records a suspension. The web server then bans the login with the service key (see /api/admin/suspend).
create or replace function public.admin_set_suspension(p_user uuid, p_hours int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_until timestamptz;
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if p_user = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  if public.admin_role(p_user) is not null then return jsonb_build_object('ok', false, 'reason', 'is_admin'); end if;
  if p_hours is null or p_hours < 0 or p_hours > 24 * 365 then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  v_until := case when p_hours = 0 then null else now() + make_interval(hours => p_hours) end;
  update public.profiles set suspended_until = v_until where id = p_user and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  perform public.admin_log(v_uid, case when p_hours = 0 then 'unsuspend' else 'suspend' end, 'user', p_user::text,
    jsonb_build_object('hours', p_hours, 'reason', left(p_reason, 500)));
  return jsonb_build_object('ok', true, 'until', v_until);
end $$;

create or replace function public.admin_games(p_date date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  return jsonb_build_object('ok', true, 'games', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'away', ta.abbreviation, 'home', th.abbreviation,
      'status', g.status, 'start', g.scheduled_start, 'inning', g.inning, 'half', g.half, 'feedState', g.feed_state, 'pausedReason', g.paused_reason,
      'isReplay', g.is_replay, 'picks', (select count(*) from public.predictions p where p.game_id = g.id)) order by g.scheduled_start)
    from public.games g join public.teams ta on ta.id = g.away_team_id join public.teams th on th.id = g.home_team_id
    where g.official_date = p_date), '[]'));
end $$;

create or replace function public.admin_game_at_bats(p_game uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  return jsonb_build_object('ok', true, 'atBats', coalesce((select jsonb_agg(jsonb_build_object('id', ab.id, 'index', ab.at_bat_index, 'inning', ab.inning, 'half', ab.half,
      'state', ab.state, 'outcome', ab.outcome, 'resultCode', ab.result_code, 'voidReason', ab.void_reason, 'adminVoided', ab.admin_voided,
      'batter', (select full_name from public.players pl where pl.id = ab.batter_id),
      'picks', (select count(*) from public.predictions p where p.at_bat_id = ab.id),
      'pendingVoid', exists (select 1 from public.admin_commands c where c.at_bat_id = ab.id and c.status = 'pending')) order by ab.at_bat_index desc)
    from public.at_bats ab where ab.game_id = p_game), '[]'));
end $$;

create or replace function public.admin_pause_game(p_game uuid, p_pause boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.admin_role(v_uid) is distinct from 'admin' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if p_pause then
    update public.games set feed_state = 'paused', paused_reason = 'admin' where id = p_game;
  else
    update public.games set feed_state = 'ok', paused_reason = null where id = p_game and paused_reason = 'admin';
  end if;
  if not found then return jsonb_build_object('ok', false, 'reason', case when p_pause then 'not_found' else 'not_paused_by_admin' end); end if;
  perform public.admin_log(v_uid, case when p_pause then 'pause_game' else 'resume_game' end, 'game', p_game::text);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_request_void(p_at_bat uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_state public.at_bat_state; v_done boolean;
begin
  if public.admin_role(v_uid) is distinct from 'admin' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if char_length(trim(coalesce(p_reason, ''))) < 3 or char_length(p_reason) > 300 then return jsonb_build_object('ok', false, 'reason', 'reason_required'); end if;
  select state, admin_voided into v_state, v_done from public.at_bats where id = p_at_bat;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_done then return jsonb_build_object('ok', false, 'reason', 'already_voided'); end if;
  if v_state in ('UPCOMING', 'CANCELLED') then return jsonb_build_object('ok', false, 'reason', 'nothing_to_void'); end if;
  insert into public.admin_commands (kind, at_bat_id, reason, requested_by) values ('void_at_bat', p_at_bat, trim(p_reason), v_uid) on conflict do nothing;
  if not found then return jsonb_build_object('ok', false, 'reason', 'already_pending'); end if;
  perform public.admin_log(v_uid, 'request_void', 'at_bat', p_at_bat::text, jsonb_build_object('reason', trim(p_reason)));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_set_role(p_username text, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_user uuid := public.user_by_username(p_username);
begin
  if public.admin_role(v_uid) is distinct from 'admin' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_role is not null and p_role not in ('admin', 'moderator') then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  if v_user = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  if p_role is null then delete from public.admins where user_id = v_user;
  else insert into public.admins (user_id, role, granted_by) values (v_user, p_role, 'admin:' || v_uid) on conflict (user_id) do update set role = excluded.role;
  end if;
  perform public.admin_log(v_uid, 'set_role', 'user', v_user::text, jsonb_build_object('role', p_role));
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.get_my_admin_role(), public.admin_overview(), public.admin_reports(text, int), public.admin_resolve_report(uuid, text, text),
  public.admin_delete_message(uuid), public.admin_reset_username(uuid), public.admin_find_user(text), public.admin_set_suspension(uuid, int, text),
  public.admin_games(date), public.admin_game_at_bats(uuid), public.admin_pause_game(uuid, boolean), public.admin_request_void(uuid, text),
  public.admin_set_role(text, text) from public, anon;
grant execute on function public.get_my_admin_role(), public.admin_overview(), public.admin_reports(text, int), public.admin_resolve_report(uuid, text, text),
  public.admin_delete_message(uuid), public.admin_reset_username(uuid), public.admin_find_user(text), public.admin_set_suspension(uuid, int, text),
  public.admin_games(date), public.admin_game_at_bats(uuid), public.admin_pause_game(uuid, boolean), public.admin_request_void(uuid, text),
  public.admin_set_role(text, text) to authenticated;

-- New tables get Supabase's default client grants; these two are server-only (RLS doesn't cover TRUNCATE).
revoke all on public.admins, public.admin_commands from anon, authenticated;
