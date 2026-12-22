-- Phase 4: accounts, profiles, stats.

-- ───────────────────────── profiles ─────────────────────────
alter table public.profiles
  add column favorite_team_id uuid references public.teams(id) on delete set null,
  add column avatar_color text not null default 'navy'
    check (avatar_color in ('navy','red','blue','green','gold','purple','orange','gray')),
  -- 'friends' behaves like 'private' until friends exist (Phase 5)
  add column profile_visibility text not null default 'public'
    check (profile_visibility in ('public','friends','private')),
  add column show_on_leaderboards boolean not null default true,
  add column deleted_at timestamptz,
  add constraint profiles_username_format check (username is null or username ~ '^[a-z0-9_]{3,20}$'),
  add constraint profiles_display_name_len check (display_name is null or char_length(display_name) between 1 and 30);

-- ───────────────────────── stats ─────────────────────────
-- Set once, the first time a pick is graded; never changed by corrections. Defines streak order.
alter table public.predictions add column graded_at timestamptz;
create index predictions_user_graded_idx on public.predictions (user_id, graded_at) where graded_at is not null;

-- Running record per fan, maintained by the worker at settlement (incremental) and
-- rebuilt from predictions + ledger on corrections and by the reconciliation job.
create table public.user_stats (
  user_id uuid primary key references auth.users(id) on delete cascade,
  graded int not null default 0,          -- won + lost
  correct int not null default 0,
  voids int not null default 0,
  lates int not null default 0,
  current_streak int not null default 0,
  longest_streak int not null default 0,
  by_outcome jsonb not null default '{}',
  points int not null default 0,          -- cache of sum(point_transactions); the ledger is the truth
  updated_at timestamptz not null default now()
);
create trigger user_stats_updated_at before update on public.user_stats for each row execute function public.set_updated_at();
alter table public.user_stats enable row level security;
revoke insert, update, delete, truncate on public.user_stats from anon, authenticated;
create policy user_stats_read_own on public.user_stats for select to authenticated using (user_id = auth.uid());

-- ───────────────────────── validation helpers ─────────────────────────
-- Small server-side word list for names. Chat moderation (Phase 6) gets a proper filter.
create or replace function public.is_inappropriate(p text) returns boolean
language sql immutable as $$
  select exists (
    select 1 from unnest(array[
      'fuck','shit','bitch','cunt','nigg','fag','dick','pussy','whore','slut','rape','nazi','hitler','retard','kkk'
    ]) w
    where regexp_replace(lower(p), '[^a-z]', '', 'g') like '%' || w || '%'
  );
$$;

create or replace function public.is_reserved_username(p text) returns boolean
language sql immutable as $$
  select lower(p) = any (array['admin','administrator','support','help','mod','moderator','staff','system',
    'diamondpitch','diamond_pitch','official','mlb','root','null','undefined','me','you','guest','deleted']);
$$;

-- ───────────────────────── update_profile ─────────────────────────
-- The only way a fan changes their profile. NULL arguments leave a field unchanged.
create or replace function public.update_profile(
  p_username text default null,
  p_display_name text default null,
  p_favorite_team_id uuid default null,
  p_clear_favorite_team boolean default false,
  p_avatar_color text default null,
  p_profile_visibility text default null,
  p_show_on_leaderboards boolean default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_hits int;
  v_username text := lower(btrim(p_username));
  v_display text := btrim(regexp_replace(p_display_name, '\s+', ' ', 'g'));
  c_limit constant int := 10;
  c_window constant interval := '1 minute';
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if exists (select 1 from public.profiles where id = v_uid and deleted_at is not null) then
    return jsonb_build_object('ok', false, 'reason', 'account_deleted');
  end if;

  insert into public.rate_limits as r (user_id, bucket, window_start, hits)
  values (v_uid, 'profile', now(), 1)
  on conflict (user_id, bucket) do update
    set hits = case when r.window_start < now() - c_window then 1 else r.hits + 1 end,
        window_start = case when r.window_start < now() - c_window then now() else r.window_start end
  returning hits into v_hits;
  if v_hits > c_limit then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  if p_username is not null then
    if v_username !~ '^[a-z0-9_]{3,20}$' then return jsonb_build_object('ok', false, 'reason', 'username_invalid'); end if;
    if public.is_reserved_username(v_username) then return jsonb_build_object('ok', false, 'reason', 'username_reserved'); end if;
    if public.is_inappropriate(v_username) then return jsonb_build_object('ok', false, 'reason', 'inappropriate'); end if;
    if exists (select 1 from public.profiles where username = v_username and id <> v_uid) then
      return jsonb_build_object('ok', false, 'reason', 'username_taken');
    end if;
  end if;
  if p_display_name is not null then
    if char_length(v_display) not between 1 and 30 or v_display ~ '[[:cntrl:]]' then
      return jsonb_build_object('ok', false, 'reason', 'display_name_invalid');
    end if;
    if public.is_inappropriate(v_display) then return jsonb_build_object('ok', false, 'reason', 'inappropriate'); end if;
  end if;
  if p_favorite_team_id is not null and not exists (select 1 from public.teams where id = p_favorite_team_id) then
    return jsonb_build_object('ok', false, 'reason', 'team_unknown');
  end if;
  if p_avatar_color is not null and p_avatar_color not in ('navy','red','blue','green','gold','purple','orange','gray') then
    return jsonb_build_object('ok', false, 'reason', 'color_invalid');
  end if;
  if p_profile_visibility is not null and p_profile_visibility not in ('public','friends','private') then
    return jsonb_build_object('ok', false, 'reason', 'visibility_invalid');
  end if;

  begin
    update public.profiles set
      username = coalesce(v_username, username),
      display_name = coalesce(v_display, display_name),
      favorite_team_id = case when p_clear_favorite_team then null else coalesce(p_favorite_team_id, favorite_team_id) end,
      avatar_color = coalesce(p_avatar_color, avatar_color),
      profile_visibility = coalesce(p_profile_visibility, profile_visibility),
      show_on_leaderboards = coalesce(p_show_on_leaderboards, show_on_leaderboards)
    where id = v_uid;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'username_taken');  -- lost a race for the same name
  end;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.update_profile(text, text, uuid, boolean, text, text, boolean) from public, anon;
grant execute on function public.update_profile(text, text, uuid, boolean, text, text, boolean) to authenticated;

-- ───────────────────────── points summary (from the ledger only) ─────────────────────────
-- Points count toward the day/week/season of the GAME's official date (Eastern), so a
-- late-night game or a later scoring correction lands where fans expect it.
create or replace function public.points_summary(p_user uuid, p_today date)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'total', coalesce(sum(t.points), 0),
    'today', coalesce(sum(t.points) filter (where g.official_date = p_today), 0),
    'week', coalesce(sum(t.points) filter (where g.official_date >= date_trunc('week', p_today)::date and g.official_date <= p_today), 0),
    'season', coalesce(sum(t.points) filter (where extract(year from g.official_date) = extract(year from p_today)), 0),
    'gamesPlayed', count(distinct p.game_id)
  )
  from public.predictions p
  left join public.point_transactions t on t.prediction_id = p.id
  left join public.games g on g.id = p.game_id
  where p.user_id = p_user and p.graded_at is not null;
$$;
revoke all on function public.points_summary(uuid, date) from public, anon, authenticated;

create or replace function public.my_summary() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return null; end if;
  return jsonb_build_object(
    'points', public.points_summary(v_uid, (now() at time zone 'America/New_York')::date),
    'stats', (select to_jsonb(s) - 'user_id' from public.user_stats s where s.user_id = v_uid)
  );
end $$;
revoke all on function public.my_summary() from public, anon;
grant execute on function public.my_summary() to authenticated;

-- ───────────────────────── public profile ─────────────────────────
-- Name, color and favorite team are always visible (they appear on leaderboards).
-- Stats only when the profile is public, or it's your own.
create or replace function public.get_profile(p_username text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_p public.profiles;
  v_self boolean;
  v_team text;
begin
  select * into v_p from public.profiles where username = lower(btrim(p_username)) and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  v_self := v_p.id = auth.uid();
  select abbreviation into v_team from public.teams where id = v_p.favorite_team_id;
  return jsonb_build_object(
    'ok', true,
    'username', v_p.username,
    'displayName', v_p.display_name,
    'avatarColor', v_p.avatar_color,
    'favoriteTeam', v_team,
    'isSelf', v_self,
    'visible', v_self or v_p.profile_visibility = 'public',
    'points', case when v_self or v_p.profile_visibility = 'public'
                   then public.points_summary(v_p.id, (now() at time zone 'America/New_York')::date) end,
    'stats', case when v_self or v_p.profile_visibility = 'public'
                  then (select to_jsonb(s) - 'user_id' from public.user_stats s where s.user_id = v_p.id) end
  );
end $$;
revoke all on function public.get_profile(text) from public, anon;
grant execute on function public.get_profile(text) to authenticated;

-- Deleted accounts: name and settings scrubbed. Ledger rows stay (append-only) but are anonymous.
create or replace function public.anonymize_profile(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update public.profiles set username = null, display_name = 'Deleted fan', favorite_team_id = null,
    avatar_color = 'gray', profile_visibility = 'private', show_on_leaderboards = false, deleted_at = now()
  where id = p_user;
$$;
revoke all on function public.anonymize_profile(uuid) from public, anon, authenticated;

-- Profile reads: hide deleted fans' rows from other users.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (deleted_at is null or id = auth.uid());

alter publication supabase_realtime add table public.user_stats;
