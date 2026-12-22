-- Phase 5: leaderboards, friends, blocks, reports, private leagues, competitions.
-- Every write goes through a security-definer function; clients get no direct write privileges.

create or replace function public.today_et() returns date
language sql stable as $$ select (now() at time zone 'America/New_York')::date $$;

-- Period start for a date (weeks start Monday, like points_summary).
create or replace function public.period_start(p_type text, p_date date) returns date
language sql immutable as $$
  select case p_type
    when 'day' then p_date
    when 'week' then date_trunc('week', p_date)::date
    when 'month' then date_trunc('month', p_date)::date
    when 'season' then date_trunc('year', p_date)::date
  end
$$;

create or replace function public.period_end(p_type text, p_start date) returns date
language sql immutable as $$
  select case p_type
    when 'day' then p_start
    when 'week' then p_start + 6
    when 'month' then (p_start + interval '1 month')::date - 1
    when 'season' then (p_start + interval '1 year')::date - 1
  end
$$;

-- ───────────────────────── leaderboards ─────────────────────────
-- One row per fan per period (global). Friends and league boards filter these rows.
create table public.leaderboard_entries (
  period_type text not null check (period_type in ('day','week','month','season')),
  period_start date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  points int not null default 0,
  graded int not null default 0,   -- won + lost (void and late are neutral)
  correct int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (period_type, period_start, user_id)
);
create index leaderboard_rank_idx on public.leaderboard_entries (period_type, period_start, points desc);
create index leaderboard_user_idx on public.leaderboard_entries (user_id);

-- The truth, straight from predictions + the ledger. Used for corrections and the nightly check.
create or replace view public.leaderboard_source as
  select t.period_type, t.period_start, p.user_id,
         coalesce(sum(tx.points), 0)::int as points,
         (count(*) filter (where p.status in ('won','lost')))::int as graded,
         (count(*) filter (where p.status = 'won'))::int as correct
    from public.predictions p
    join public.games g on g.id = p.game_id
    left join lateral (select sum(points)::int as points from public.point_transactions x where x.prediction_id = p.id) tx on true
    cross join lateral (values
      ('day', g.official_date),
      ('week', date_trunc('week', g.official_date)::date),
      ('month', date_trunc('month', g.official_date)::date),
      ('season', date_trunc('year', g.official_date)::date)) t(period_type, period_start)
   where p.graded_at is not null
   group by 1, 2, 3;
revoke all on public.leaderboard_source from anon, authenticated;

-- Rebuild some fans' rows for the periods containing some dates (scoring corrections).
create or replace function public.leaderboard_rebuild(p_users uuid[], p_dates date[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  create temp table if not exists _lb_periods (period_type text, period_start date) on commit drop;
  truncate _lb_periods;
  insert into _lb_periods
    select distinct t, public.period_start(t, d) from unnest(p_dates) d cross join unnest(array['day','week','month','season']) t;
  delete from public.leaderboard_entries e
   using _lb_periods pp
   where e.user_id = any(p_users) and e.period_type = pp.period_type and e.period_start = pp.period_start;
  insert into public.leaderboard_entries (period_type, period_start, user_id, points, graded, correct)
    select s.period_type, s.period_start, s.user_id, s.points, s.graded, s.correct
      from public.leaderboard_source s join _lb_periods pp using (period_type, period_start)
     where s.user_id = any(p_users)
     order by s.user_id;
end $$;
revoke all on function public.leaderboard_rebuild(uuid[], date[]) from public, anon, authenticated;

-- ───────────────────────── friends, blocks, reports ─────────────────────────
create table public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (from_user <> to_user)
);
create unique index friend_requests_one_pending on public.friend_requests (from_user, to_user) where status = 'pending';
create index friend_requests_to on public.friend_requests (to_user) where status = 'pending';

create table public.friendships (
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
create index friendships_b on public.friendships (user_b);

create table public.blocks (
  blocker uuid not null references auth.users(id) on delete cascade,
  blocked uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index blocks_blocked on public.blocks (blocked);

create table public.user_reports (
  id uuid primary key default gen_random_uuid(),
  reporter uuid not null references auth.users(id) on delete cascade,
  reported uuid not null references auth.users(id) on delete cascade,
  reason text not null check (reason in ('username','harassment','cheating','spam','other')),
  details text check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open','reviewed','actioned','dismissed')),
  created_at timestamptz not null default now()
);

create or replace function public.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.friendships where user_a = least(a, b) and user_b = greatest(a, b))
$$;
revoke all on function public.are_friends(uuid, uuid) from public, anon, authenticated;

create or replace function public.is_blocked_either(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.blocks where (blocker = a and blocked = b) or (blocker = b and blocked = a))
$$;
revoke all on function public.is_blocked_either(uuid, uuid) from public, anon, authenticated;

-- Shared fixed-window rate limiter: true = allowed.
create or replace function public.hit_rate_limit(p_user uuid, p_bucket text, p_limit int, p_window interval) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_hits int;
begin
  insert into public.rate_limits as r (user_id, bucket, window_start, hits)
  values (p_user, p_bucket, now(), 1)
  on conflict (user_id, bucket) do update
    set hits = case when r.window_start < now() - p_window then 1 else r.hits + 1 end,
        window_start = case when r.window_start < now() - p_window then now() else r.window_start end
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;
revoke all on function public.hit_rate_limit(uuid, text, int, interval) from public, anon, authenticated;

-- Look up an active fan by username.
create or replace function public.user_by_username(p_username text) returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.profiles where username = lower(btrim(p_username)) and deleted_at is null
$$;
revoke all on function public.user_by_username(text) from public, anon, authenticated;

create or replace function public.relationship(p_me uuid, p_other uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_me = p_other then 'self'
    when public.are_friends(p_me, p_other) then 'friend'
    when exists (select 1 from public.blocks where blocker = p_me and blocked = p_other) then 'blocked'
    when exists (select 1 from public.friend_requests where from_user = p_me and to_user = p_other and status = 'pending') then 'pending_out'
    when exists (select 1 from public.friend_requests where from_user = p_other and to_user = p_me and status = 'pending') then 'pending_in'
    else 'none' end
$$;
revoke all on function public.relationship(uuid, uuid) from public, anon, authenticated;

create or replace function public.search_users(p_query text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_q text := lower(btrim(coalesce(p_query, '')));
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if char_length(v_q) < 2 then return jsonb_build_object('ok', true, 'results', '[]'::jsonb); end if;
  if not public.hit_rate_limit(v_uid, 'search', 60, interval '1 minute') then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  return jsonb_build_object('ok', true, 'results', coalesce((
    select jsonb_agg(r order by r->>'username') from (
      select jsonb_build_object('username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
                                'relationship', public.relationship(v_uid, p.id)) as r
        from public.profiles p
       where p.deleted_at is null and p.username is not null and p.id <> v_uid
         and (p.username like v_q || '%' or lower(p.display_name) like '%' || v_q || '%')
         and not public.is_blocked_either(v_uid, p.id)
       order by p.username limit 20) x), '[]'::jsonb));
end $$;

create or replace function public.send_friend_request(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_to uuid; v_rev uuid;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  v_to := public.user_by_username(p_username);
  if v_to is null or public.is_blocked_either(v_uid, v_to) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_to = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  if public.are_friends(v_uid, v_to) then return jsonb_build_object('ok', true, 'status', 'friends'); end if;
  if not public.hit_rate_limit(v_uid, 'friend_request', 20, interval '1 hour') then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;
  -- They already asked me: accept instead.
  select id into v_rev from public.friend_requests where from_user = v_to and to_user = v_uid and status = 'pending' for update;
  if found then return public.respond_friend_request(v_rev, true); end if;
  if exists (select 1 from public.friend_requests where from_user = v_uid and to_user = v_to and status = 'pending') then
    return jsonb_build_object('ok', true, 'status', 'pending');
  end if;
  if (select count(*) from public.friend_requests where from_user = v_uid and status = 'pending') >= 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_pending');
  end if;
  insert into public.friend_requests (from_user, to_user) values (v_uid, v_to);
  insert into public.notifications (user_id, type, title, body, data)
    select v_to, 'friend_request', 'New friend request',
           coalesce(p.display_name, 'A fan') || ' wants to be friends.', jsonb_build_object('from', p.username)
      from public.profiles p where p.id = v_uid;
  return jsonb_build_object('ok', true, 'status', 'pending');
end $$;

create or replace function public.respond_friend_request(p_request uuid, p_accept boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_req public.friend_requests;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  select * into v_req from public.friend_requests where id = p_request and to_user = v_uid and status = 'pending' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  update public.friend_requests set status = case when p_accept then 'accepted' else 'declined' end, responded_at = now() where id = p_request;
  if p_accept then
    insert into public.friendships (user_a, user_b) values (least(v_uid, v_req.from_user), greatest(v_uid, v_req.from_user)) on conflict do nothing;
    insert into public.notifications (user_id, type, title, body, data)
      select v_req.from_user, 'friend_accepted', 'Friend request accepted',
             coalesce(p.display_name, 'A fan') || ' accepted your request.', jsonb_build_object('username', p.username)
        from public.profiles p where p.id = v_uid;
  end if;
  return jsonb_build_object('ok', true, 'status', case when p_accept then 'friends' else 'declined' end);
end $$;

create or replace function public.cancel_friend_request(p_request uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update public.friend_requests set status = 'cancelled', responded_at = now()
   where id = p_request and from_user = auth.uid() and status = 'pending';
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.remove_friend(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid := public.user_by_username(p_username);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  delete from public.friendships where user_a = least(v_uid, v_other) and user_b = greatest(v_uid, v_other);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.block_user(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid := public.user_by_username(p_username);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if v_other is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_other = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  insert into public.blocks (blocker, blocked) values (v_uid, v_other) on conflict do nothing;
  delete from public.friendships where user_a = least(v_uid, v_other) and user_b = greatest(v_uid, v_other);
  update public.friend_requests set status = 'cancelled', responded_at = now()
   where status = 'pending' and ((from_user = v_uid and to_user = v_other) or (from_user = v_other and to_user = v_uid));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.unblock_user(p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  delete from public.blocks b using public.profiles p
   where b.blocker = auth.uid() and b.blocked = p.id and p.username = lower(btrim(p_username));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.report_user(p_username text, p_reason text, p_details text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid := public.user_by_username(p_username);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if v_other is null or v_other = v_uid then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_reason not in ('username','harassment','cheating','spam','other') then return jsonb_build_object('ok', false, 'reason', 'reason_invalid'); end if;
  if char_length(coalesce(p_details, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'details_too_long'); end if;
  if not public.hit_rate_limit(v_uid, 'report', 10, interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  insert into public.user_reports (reporter, reported, reason, details) values (v_uid, v_other, p_reason, nullif(btrim(p_details), ''));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.list_friends() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_season date := public.period_start('season', public.today_et());
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true,
    'friends', coalesce((select jsonb_agg(jsonb_build_object(
        'username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
        'seasonPoints', coalesce(e.points, 0), 'streak', coalesce(s.current_streak, 0)) order by coalesce(e.points, 0) desc, p.username)
      from public.friendships f
      join public.profiles p on p.id = case when f.user_a = v_uid then f.user_b else f.user_a end and p.deleted_at is null
      left join public.leaderboard_entries e on e.user_id = p.id and e.period_type = 'season' and e.period_start = v_season
      left join public.user_stats s on s.user_id = p.id
      where v_uid in (f.user_a, f.user_b)), '[]'::jsonb),
    'incoming', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color) order by r.created_at desc)
      from public.friend_requests r join public.profiles p on p.id = r.from_user and p.deleted_at is null
      where r.to_user = v_uid and r.status = 'pending'), '[]'::jsonb),
    'outgoing', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color) order by r.created_at desc)
      from public.friend_requests r join public.profiles p on p.id = r.to_user and p.deleted_at is null
      where r.from_user = v_uid and r.status = 'pending'), '[]'::jsonb),
    'blocked', coalesce((select jsonb_agg(jsonb_build_object('username', p.username, 'displayName', p.display_name) order by p.username)
      from public.blocks b join public.profiles p on p.id = b.blocked where b.blocker = v_uid), '[]'::jsonb));
end $$;

-- Head-to-head with a friend: shared at-bats and game-by-game record (more points in a game = a win).
create or replace function public.get_head_to_head(p_username text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid := public.user_by_username(p_username); v jsonb; g jsonb;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if v_other is null or not public.are_friends(v_uid, v_other) then return jsonb_build_object('ok', false, 'reason', 'friends_only'); end if;
  select jsonb_build_object(
      'sharedAtBats', count(*),
      'bothCorrect', count(*) filter (where a.status = 'won' and b.status = 'won'),
      'onlyMe', count(*) filter (where a.status = 'won' and b.status = 'lost'),
      'onlyThem', count(*) filter (where a.status = 'lost' and b.status = 'won'),
      'bothWrong', count(*) filter (where a.status = 'lost' and b.status = 'lost'),
      'samePick', count(*) filter (where a.outcome = b.outcome))
    into v
    from public.predictions a join public.predictions b on b.at_bat_id = a.at_bat_id and b.user_id = v_other
   where a.user_id = v_uid and a.status in ('won','lost') and b.status in ('won','lost');
  with per_game as (
    select p.game_id,
           coalesce(sum(t.points) filter (where p.user_id = v_uid), 0) as mine,
           coalesce(sum(t.points) filter (where p.user_id = v_other), 0) as theirs,
           count(distinct p.user_id) as players
      from public.predictions p left join public.point_transactions t on t.prediction_id = p.id
     where p.user_id in (v_uid, v_other) and p.graded_at is not null
     group by p.game_id)
  select jsonb_build_object('wins', count(*) filter (where mine > theirs), 'losses', count(*) filter (where mine < theirs),
                            'ties', count(*) filter (where mine = theirs))
    into g from per_game where players = 2;
  return jsonb_build_object('ok', true, 'atBats', v, 'games', g,
    'seasonPoints', jsonb_build_object(
      'me', coalesce((select points from public.leaderboard_entries where user_id = v_uid and period_type = 'season' and period_start = public.period_start('season', public.today_et())), 0),
      'them', coalesce((select points from public.leaderboard_entries where user_id = v_other and period_type = 'season' and period_start = public.period_start('season', public.today_et())), 0)));
end $$;

-- "Friends only" profiles now mean something.
create or replace function public.get_profile(p_username text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_p public.profiles;
  v_uid uuid := auth.uid();
  v_self boolean;
  v_visible boolean;
  v_team text;
begin
  select * into v_p from public.profiles where username = lower(btrim(p_username)) and deleted_at is null;
  if not found or (v_uid is not null and v_p.id <> v_uid and public.is_blocked_either(v_uid, v_p.id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_self := v_p.id = v_uid;
  v_visible := v_self or v_p.profile_visibility = 'public'
               or (v_p.profile_visibility = 'friends' and public.are_friends(v_uid, v_p.id));
  select abbreviation into v_team from public.teams where id = v_p.favorite_team_id;
  return jsonb_build_object(
    'ok', true,
    'username', v_p.username,
    'displayName', v_p.display_name,
    'avatarColor', v_p.avatar_color,
    'favoriteTeam', v_team,
    'isSelf', v_self,
    'relationship', public.relationship(v_uid, v_p.id),
    'visible', v_visible,
    'points', case when v_visible then public.points_summary(v_p.id, public.today_et()) end,
    'stats', case when v_visible then (select to_jsonb(s) - 'user_id' from public.user_stats s where s.user_id = v_p.id) end
  );
end $$;

-- ───────────────────────── private leagues ─────────────────────────
create table public.leagues (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 3 and 40),
  description text not null default '' check (char_length(description) <= 200),
  color text not null default 'navy' check (color in ('navy','red','blue','green','gold','purple','orange','gray')),
  invite_code text not null unique,
  owner_id uuid not null references auth.users(id),
  member_limit int not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create trigger leagues_updated_at before update on public.leagues for each row execute function public.set_updated_at();

create table public.league_members (
  league_id uuid not null references public.leagues(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
  joined_at timestamptz not null default now(),
  primary key (league_id, user_id)
);
create index league_members_user on public.league_members (user_id);

-- 8 characters without look-alikes (no 0/O, 1/I/L).
create or replace function public.new_invite_code() returns text
language plpgsql volatile as $$
declare v text; alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  loop
    v := '';
    for i in 1..8 loop v := v || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1); end loop;
    exit when not exists (select 1 from public.leagues where invite_code = v);
  end loop;
  return v;
end $$;

create or replace function public.league_role(p_league uuid, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role from public.league_members m join public.leagues l on l.id = m.league_id
   where m.league_id = p_league and m.user_id = p_user and l.deleted_at is null
$$;
revoke all on function public.league_role(uuid, uuid) from public, anon, authenticated;

create or replace function public.league_text_problem(p_name text, p_description text) returns text
language sql immutable as $$
  select case
    when p_name is not null and char_length(btrim(p_name)) not between 3 and 40 then 'name_invalid'
    when p_description is not null and char_length(btrim(p_description)) > 200 then 'description_invalid'
    when public.is_inappropriate(coalesce(p_name, '') || ' ' || coalesce(p_description, '')) then 'inappropriate'
  end
$$;

create or replace function public.create_league(p_name text, p_description text default '', p_color text default 'navy') returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid; v_problem text;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  v_problem := public.league_text_problem(p_name, coalesce(p_description, ''));
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem); end if;
  if coalesce(p_color, 'navy') not in ('navy','red','blue','green','gold','purple','orange','gray') then
    return jsonb_build_object('ok', false, 'reason', 'color_invalid');
  end if;
  if (select count(*) from public.leagues where owner_id = v_uid and deleted_at is null) >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_leagues');
  end if;
  if not public.hit_rate_limit(v_uid, 'league_create', 5, interval '1 day') then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;
  insert into public.leagues (name, description, color, invite_code, owner_id)
    values (regexp_replace(btrim(p_name), '\s+', ' ', 'g'), btrim(coalesce(p_description, '')), coalesce(p_color, 'navy'), public.new_invite_code(), v_uid)
    returning id into v_id;
  insert into public.league_members (league_id, user_id, role) values (v_id, v_uid, 'owner');
  return jsonb_build_object('ok', true, 'leagueId', v_id, 'inviteCode', (select invite_code from public.leagues where id = v_id));
end $$;

-- What a code points to (for the join screen). Rate-limited with joins so codes can't be guessed.
create or replace function public.league_preview(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_l public.leagues;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'league_join', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select * into v_l from public.leagues where invite_code = upper(btrim(p_code)) and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  return jsonb_build_object('ok', true, 'leagueId', v_l.id, 'name', v_l.name, 'description', v_l.description, 'color', v_l.color,
    'members', (select count(*) from public.league_members where league_id = v_l.id),
    'isMember', public.league_role(v_l.id, v_uid) is not null);
end $$;

create or replace function public.join_league(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_l public.leagues;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'league_join', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select * into v_l from public.leagues where invite_code = upper(btrim(p_code)) and deleted_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if public.league_role(v_l.id, v_uid) is not null then return jsonb_build_object('ok', true, 'leagueId', v_l.id, 'status', 'already_member'); end if;
  if (select count(*) from public.league_members where league_id = v_l.id) >= v_l.member_limit then
    return jsonb_build_object('ok', false, 'reason', 'league_full');
  end if;
  insert into public.league_members (league_id, user_id) values (v_l.id, v_uid);
  return jsonb_build_object('ok', true, 'leagueId', v_l.id, 'status', 'joined');
end $$;

create or replace function public.leave_league(p_league uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text := public.league_role(p_league, auth.uid());
begin
  if v_role is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  if v_role = 'owner' then return jsonb_build_object('ok', false, 'reason', 'owner_must_transfer'); end if;
  delete from public.league_members where league_id = p_league and user_id = auth.uid();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.update_league(p_league uuid, p_name text default null, p_description text default null, p_color text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text := public.league_role(p_league, auth.uid()); v_problem text;
begin
  if v_role not in ('owner','admin') or v_role is null then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  v_problem := public.league_text_problem(p_name, p_description);
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem); end if;
  if p_color is not null and p_color not in ('navy','red','blue','green','gold','purple','orange','gray') then
    return jsonb_build_object('ok', false, 'reason', 'color_invalid');
  end if;
  update public.leagues set name = coalesce(regexp_replace(btrim(p_name), '\s+', ' ', 'g'), name),
                            description = coalesce(btrim(p_description), description), color = coalesce(p_color, color)
   where id = p_league;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.rotate_league_code(p_league uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if coalesce(public.league_role(p_league, auth.uid()), '') not in ('owner','admin') then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  update public.leagues set invite_code = public.new_invite_code() where id = p_league returning invite_code into v_code;
  return jsonb_build_object('ok', true, 'inviteCode', v_code);
end $$;

-- Owner: promote to admin / demote to member / hand over ownership.
create or replace function public.set_league_role(p_league uuid, p_username text, p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_target uuid := public.user_by_username(p_username);
begin
  if public.league_role(p_league, v_uid) is distinct from 'owner' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if v_target is null or public.league_role(p_league, v_target) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  if v_target = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  if p_role = 'owner' then
    update public.league_members set role = 'admin' where league_id = p_league and user_id = v_uid;
    update public.league_members set role = 'owner' where league_id = p_league and user_id = v_target;
    update public.leagues set owner_id = v_target where id = p_league;
  elsif p_role in ('admin','member') then
    update public.league_members set role = p_role where league_id = p_league and user_id = v_target;
  else
    return jsonb_build_object('ok', false, 'reason', 'role_invalid');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Owner removes anyone; admins remove members only.
create or replace function public.remove_league_member(p_league uuid, p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me text := public.league_role(p_league, auth.uid()); v_target uuid := public.user_by_username(p_username); v_their text;
begin
  v_their := public.league_role(p_league, v_target);
  if v_their is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  if not (v_me = 'owner' and v_their <> 'owner') and not (v_me = 'admin' and v_their = 'member') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  delete from public.league_members where league_id = p_league and user_id = v_target;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_league(p_league uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.league_role(p_league, auth.uid()) is distinct from 'owner' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  update public.leagues set deleted_at = now(), invite_code = 'DELETED-' || id::text where id = p_league;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.my_leagues() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true, 'leagues', coalesce((
    select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'color', l.color, 'role', m.role,
             'members', (select count(*) from public.league_members x where x.league_id = l.id)) order by l.name)
      from public.league_members m join public.leagues l on l.id = m.league_id and l.deleted_at is null
     where m.user_id = v_uid), '[]'::jsonb));
end $$;

create or replace function public.get_league(p_league uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_role text := public.league_role(p_league, auth.uid()); v_l public.leagues;
begin
  if v_role is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select * into v_l from public.leagues where id = p_league;
  return jsonb_build_object('ok', true, 'id', v_l.id, 'name', v_l.name, 'description', v_l.description, 'color', v_l.color,
    'inviteCode', v_l.invite_code, 'myRole', v_role, 'memberLimit', v_l.member_limit, 'createdAt', v_l.created_at,
    'members', (select jsonb_agg(jsonb_build_object('username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
                  'role', m.role, 'isSelf', m.user_id = v_uid) order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, p.display_name)
                from public.league_members m join public.profiles p on p.id = m.user_id where m.league_id = p_league));
end $$;

-- ───────────────────────── leaderboard reads ─────────────────────────
-- Ranks by points (ties share a rank). Movement = rank now vs rank before today's points.
-- Accuracy only from 20 graded picks. Global hides fans who opted out; friends and leagues show members.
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
  v_rows jsonb; v_me jsonb; v_total int;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_period not in ('day','week','month','season') then return jsonb_build_object('ok', false, 'reason', 'period_invalid'); end if;
  if p_scope not in ('global','friends','league') then return jsonb_build_object('ok', false, 'reason', 'scope_invalid'); end if;
  if p_scope = 'league' and public.league_role(p_league, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  v_start := public.period_start(p_period, v_date);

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

-- ───────────────────────── competitions ─────────────────────────
-- Daily, weekly and season competitions, global and per league. Results are frozen once the
-- period is over and every game in it is final. Titles only: no prizes, no entry fees.
create table public.competitions (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('global','league')),
  league_id uuid references public.leagues(id) on delete cascade,
  period_type text not null check (period_type in ('day','week','season')),
  period_start date not null,
  period_end date not null,
  entrants int not null default 0,
  finalized_at timestamptz not null default now(),
  check ((scope = 'league') = (league_id is not null))
);
create unique index competitions_unique on public.competitions
  (scope, coalesce(league_id, '00000000-0000-0000-0000-000000000000'::uuid), period_type, period_start);

create table public.competition_results (
  competition_id uuid not null references public.competitions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  rank int not null,
  points int not null,
  graded int not null,
  correct int not null,
  primary key (competition_id, user_id)
);
create index competition_results_user on public.competition_results (user_id);

-- Is every game dated inside the period finished, with nothing left to settle?
create or replace function public.period_complete(p_start date, p_end date) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from public.games g
     where g.official_date between p_start and p_end
       and (g.status not in ('final','cancelled','postponed')
            or exists (select 1 from public.at_bats ab where ab.game_id = g.id and ab.state in ('UPCOMING','OPEN','LOCKED'))))
$$;
revoke all on function public.period_complete(date, date) from public, anon, authenticated;

create or replace function public.list_competitions(p_scope text default 'global', p_league uuid default null, p_limit int default 10) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_scope = 'league' and public.league_role(p_league, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  return jsonb_build_object('ok', true, 'competitions', coalesce((
    select jsonb_agg(x.j order by x.period_end desc, x.period_type) from (
      select c.period_end, c.period_type, jsonb_build_object(
        'id', c.id, 'periodType', c.period_type, 'periodStart', c.period_start, 'periodEnd', c.period_end, 'entrants', c.entrants,
        'winners', (select jsonb_agg(jsonb_build_object('displayName', p.display_name, 'username', p.username, 'points', r.points) order by p.display_name)
                      from public.competition_results r join public.profiles p on p.id = r.user_id where r.competition_id = c.id and r.rank = 1),
        'myRank', (select r.rank from public.competition_results r where r.competition_id = c.id and r.user_id = v_uid)) as j
        from public.competitions c
       where c.scope = p_scope and (p_scope = 'global' or c.league_id = p_league)
       order by c.period_end desc limit least(coalesce(p_limit, 10), 50)) x), '[]'::jsonb));
end $$;

-- ───────────────────────── security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['leaderboard_entries','friend_requests','friendships','blocks','user_reports','leagues','league_members','competitions','competition_results']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Fans may read their own rows directly (realtime); everything else goes through the functions above.
create policy leaderboard_read_own on public.leaderboard_entries for select to authenticated using (user_id = auth.uid());
create policy friend_requests_read_own on public.friend_requests for select to authenticated using (auth.uid() in (from_user, to_user));
create policy friendships_read_own on public.friendships for select to authenticated using (auth.uid() in (user_a, user_b));
create policy blocks_read_own on public.blocks for select to authenticated using (blocker = auth.uid());
create policy league_members_read_own on public.league_members for select to authenticated using (user_id = auth.uid());
create policy competition_results_read_own on public.competition_results for select to authenticated using (user_id = auth.uid());

do $$
declare f text;
begin
  foreach f in array array[
    'search_users(text)', 'send_friend_request(text)', 'respond_friend_request(uuid, boolean)', 'cancel_friend_request(uuid)',
    'remove_friend(text)', 'block_user(text)', 'unblock_user(text)', 'report_user(text, text, text)', 'list_friends()',
    'get_head_to_head(text)', 'get_profile(text)', 'create_league(text, text, text)', 'league_preview(text)', 'join_league(text)',
    'leave_league(uuid)', 'update_league(uuid, text, text, text)', 'rotate_league_code(uuid)', 'set_league_role(uuid, text, text)',
    'remove_league_member(uuid, text)', 'delete_league(uuid)', 'my_leagues()', 'get_league(uuid)',
    'get_leaderboard(text, text, uuid, date, int)', 'list_competitions(text, uuid, int)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke all on function public.new_invite_code() from public, anon, authenticated;
revoke all on function public.league_text_problem(text, text) from public, anon, authenticated;
