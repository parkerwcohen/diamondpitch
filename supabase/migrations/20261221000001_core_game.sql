-- Diamond Pitch — Phase 2 core game schema.
-- Rule of thumb: users can READ public game data and their own rows. Every write that
-- matters (games, at-bats, odds, settlements, points) is done by the worker using the
-- service role. Picks go only through submit_prediction().

create extension if not exists pgcrypto;

-- ───────────────────────── enums ─────────────────────────
create type public.at_bat_state as enum ('UPCOMING','OPEN','LOCKED','SETTLED','VOIDED','CANCELLED');
create type public.pick_outcome as enum ('STRIKEOUT','WALK','IN_PLAY_OUT','HIT','HOME_RUN');
create type public.prediction_status as enum ('open','locked','won','lost','void','late');
create type public.feed_state as enum ('ok','stale','paused');
create type public.ledger_kind as enum ('award','reversal','adjustment');

-- ───────────────────────── helpers ─────────────────────────
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function public.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'P0001';
end $$;

-- ───────────────────────── reference data ─────────────────────────
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'mlb',
  provider_id text not null,
  abbreviation text not null,
  name text not null,
  short_name text,
  primary_color text,
  secondary_color text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_id)
);

create table public.venues (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'mlb',
  provider_id text not null,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_id)
);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'mlb',
  provider_id text not null,
  full_name text not null,
  bats text check (bats in ('L','R','S')),
  throws text check (throws in ('L','R','S')),
  primary_position text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_id)
);

create table public.league_season_rates (
  season int primary key,
  totals jsonb not null,
  probabilities jsonb not null,
  source text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ───────────────────────── games ─────────────────────────
create table public.games (
  id uuid primary key default gen_random_uuid(),
  provider text not null,                 -- 'mlb' | 'replay'
  provider_game_id text not null,
  source_game_id text,                    -- for replays: the original MLB gamePk
  official_date date not null,
  scheduled_start timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','pregame','live','delayed','suspended','postponed','final','cancelled')),
  detailed_status text,
  home_team_id uuid not null references public.teams(id),
  away_team_id uuid not null references public.teams(id),
  venue_id uuid references public.venues(id),
  inning int,
  half text check (half in ('top','bottom')),
  outs int not null default 0 check (outs between 0 and 3),
  balls int not null default 0 check (balls between 0 and 4),
  strikes int not null default 0 check (strikes between 0 and 3),
  runners jsonb not null default '{"first":false,"second":false,"third":false}',
  home_score int not null default 0,
  away_score int not null default 0,
  current_at_bat_index int,
  last_play_description text,
  last_event_at timestamptz,
  feed_state public.feed_state not null default 'ok',
  paused_reason text,
  is_replay boolean not null default false,
  replay_speed numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_game_id)
);
create index games_official_date_idx on public.games (official_date);
create index games_status_idx on public.games (status);

create table public.game_events (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.games(id) on delete cascade,
  idempotency_key text not null unique,
  kind text not null,
  at_bat_index int,
  provider_ts timestamptz not null,
  received_at timestamptz not null default now(),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index game_events_game_idx on public.game_events (game_id, provider_ts);

create table public.feed_health (
  game_id uuid primary key references public.games(id) on delete cascade,
  last_poll_at timestamptz,
  last_success_at timestamptz,
  last_change_at timestamptz,
  lag_ms int,
  consecutive_errors int not null default 0,
  events_processed int not null default 0,
  duplicates_dropped int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ───────────────────────── odds ─────────────────────────
create table public.model_versions (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  params jsonb not null default '{}',
  validated boolean not null default false,  -- odds are labelled "unvalidated" until a backtest passes
  backtest_report jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.odds_config_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null unique,
  reward_factor numeric not null check (reward_factor > 0 and reward_factor <= 1),
  base_reward int not null check (base_reward > 0),
  min_multiplier numeric not null check (min_multiplier >= 1),
  max_multiplier numeric not null,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (max_multiplier >= min_multiplier)
);
create unique index odds_config_one_active on public.odds_config_versions (active) where active;

create table public.at_bats (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  at_bat_index int not null,
  inning int,
  half text check (half in ('top','bottom')),
  batter_id uuid references public.players(id),
  pitcher_id uuid references public.players(id),
  state public.at_bat_state not null default 'UPCOMING',
  opened_at timestamptz,
  locked_at timestamptz,             -- server time the lock was applied
  lock_provider_ts timestamptz,      -- provider time of the first pitch / IBB
  result_code text,
  result_description text,
  outcome public.pick_outcome,
  void_reason text,
  pending_void_reason text,
  on_hold boolean not null default false,
  settled_at timestamptz,
  version int not null default 0,
  current_snapshot_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (game_id, at_bat_index)
);
create index at_bats_game_state_idx on public.at_bats (game_id, state);

create table public.odds_snapshots (
  id uuid primary key default gen_random_uuid(),
  at_bat_id uuid not null references public.at_bats(id) on delete cascade,
  model_version_id uuid not null references public.model_versions(id),
  config_version_id uuid not null references public.odds_config_versions(id),
  probabilities jsonb not null,
  void_probability numeric not null,
  multipliers jsonb not null,
  points jsonb not null,
  inputs jsonb not null,
  inputs_hash text not null,
  validated boolean not null default false,
  created_at timestamptz not null default now()
);
create index odds_snapshots_at_bat_idx on public.odds_snapshots (at_bat_id);
create trigger odds_snapshots_immutable before update or delete or truncate on public.odds_snapshots
  for each statement execute function public.forbid_mutation();

alter table public.at_bats
  add constraint at_bats_current_snapshot_fk foreign key (current_snapshot_id) references public.odds_snapshots(id);

-- ───────────────────────── users & predictions ─────────────────────────
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', 'Fan ' || left(new.id::text, 4)))
  on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.predictions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  at_bat_id uuid not null references public.at_bats(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  outcome public.pick_outcome not null,
  snapshot_id uuid not null references public.odds_snapshots(id),
  points_if_correct int not null check (points_if_correct >= 0),
  status public.prediction_status not null default 'open',
  void_reason text,
  points_awarded int not null default 0,  -- cache of the ledger; the ledger is the truth
  picked_at timestamptz not null default now(),  -- server time of the user's last change; ONLY submit_prediction sets it
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, at_bat_id)
);
create index predictions_at_bat_idx on public.predictions (at_bat_id, status);
create index predictions_user_game_idx on public.predictions (user_id, game_id);

create table public.prediction_rejections (
  id bigint generated always as identity primary key,
  user_id uuid,
  at_bat_id uuid,
  outcome text,
  reason text not null,
  attempted_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default now()
);
create index prediction_rejections_at_bat_idx on public.prediction_rejections (at_bat_id);

create table public.rate_limits (
  user_id uuid not null,
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (user_id, bucket)
);

-- ───────────────────────── settlement & ledger ─────────────────────────
create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  at_bat_id uuid not null references public.at_bats(id) on delete cascade,
  version int not null,
  kind text not null check (kind in ('settle','void','correction')),
  outcome public.pick_outcome,
  result_code text,
  reason text,
  settled_by text not null default 'worker',
  created_at timestamptz not null default now(),
  unique (at_bat_id, version)               -- each version settles exactly once
);
create trigger settlements_immutable before update or delete or truncate on public.settlements
  for each statement execute function public.forbid_mutation();

create table public.point_transactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  prediction_id uuid not null references public.predictions(id),
  settlement_id uuid not null references public.settlements(id),
  game_id uuid not null references public.games(id),
  kind public.ledger_kind not null,
  points int not null,
  created_at timestamptz not null default now(),
  unique (prediction_id, settlement_id, kind)  -- re-running a settlement can't double-pay
);
create index point_transactions_user_idx on public.point_transactions (user_id, created_at);
create trigger point_transactions_append_only before update or delete or truncate on public.point_transactions
  for each statement execute function public.forbid_mutation();

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  data jsonb not null default '{}',
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['teams','venues','players','league_season_rates','games','feed_health',
    'model_versions','odds_config_versions','at_bats','profiles','predictions','notifications']
  loop
    execute format('create trigger %I_updated_at before update on public.%I for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ───────────────────────── submit_prediction ─────────────────────────
-- The ONLY way a user writes a pick. Server-authoritative:
--  * row-locks the at-bat FOR SHARE; the worker's lock UPDATE needs a conflicting lock,
--    so a pick either commits entirely before the lock or sees LOCKED and is rejected;
--  * uses the database clock, never the client's;
--  * logs every rejection; returns a result instead of raising, so the log row survives.
create or replace function public.submit_prediction(p_at_bat_id uuid, p_outcome public.pick_outcome)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_ab record;
  v_points int;
  v_hits int;
  v_pred public.predictions;
  c_limit constant int := 20;            -- picks per window
  c_window constant interval := '10 seconds';
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  end if;

  insert into public.rate_limits as r (user_id, bucket, window_start, hits)
  values (v_uid, 'prediction', now(), 1)
  on conflict (user_id, bucket) do update
    set hits = case when r.window_start < now() - c_window then 1 else r.hits + 1 end,
        window_start = case when r.window_start < now() - c_window then now() else r.window_start end
  returning hits into v_hits;
  if v_hits > c_limit then
    insert into public.prediction_rejections (user_id, at_bat_id, outcome, reason)
    values (v_uid, p_at_bat_id, p_outcome::text, 'rate_limited');
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  select ab.id, ab.state, ab.game_id, ab.current_snapshot_id, g.feed_state
    into v_ab
    from public.at_bats ab
    join public.games g on g.id = ab.game_id
   where ab.id = p_at_bat_id
     for share of ab;

  if not found then
    insert into public.prediction_rejections (user_id, at_bat_id, outcome, reason)
    values (v_uid, p_at_bat_id, p_outcome::text, 'no_such_at_bat');
    return jsonb_build_object('ok', false, 'reason', 'no_such_at_bat');
  end if;

  if v_ab.state <> 'OPEN' then
    insert into public.prediction_rejections (user_id, at_bat_id, outcome, reason)
    values (v_uid, p_at_bat_id, p_outcome::text, 'not_open:' || v_ab.state);
    return jsonb_build_object('ok', false, 'reason', 'locked', 'state', v_ab.state);
  end if;

  if v_ab.feed_state <> 'ok' then
    insert into public.prediction_rejections (user_id, at_bat_id, outcome, reason)
    values (v_uid, p_at_bat_id, p_outcome::text, 'paused');
    return jsonb_build_object('ok', false, 'reason', 'paused');
  end if;

  if v_ab.current_snapshot_id is null then
    insert into public.prediction_rejections (user_id, at_bat_id, outcome, reason)
    values (v_uid, p_at_bat_id, p_outcome::text, 'no_odds');
    return jsonb_build_object('ok', false, 'reason', 'no_odds');
  end if;

  -- Clearing a pick
  if p_outcome is null then
    delete from public.predictions where user_id = v_uid and at_bat_id = p_at_bat_id;
    return jsonb_build_object('ok', true, 'cleared', true);
  end if;

  select (s.points ->> p_outcome::text)::int into v_points
    from public.odds_snapshots s where s.id = v_ab.current_snapshot_id;

  insert into public.predictions as p (user_id, at_bat_id, game_id, outcome, snapshot_id, points_if_correct, status)
  values (v_uid, p_at_bat_id, v_ab.game_id, p_outcome, v_ab.current_snapshot_id, v_points, 'open')
  on conflict (user_id, at_bat_id) do update
    set outcome = excluded.outcome,
        snapshot_id = excluded.snapshot_id,
        points_if_correct = excluded.points_if_correct,
        status = 'open',
        void_reason = null,
        picked_at = now()
  returning * into v_pred;

  return jsonb_build_object('ok', true, 'prediction', to_jsonb(v_pred));
end $$;

revoke all on function public.submit_prediction(uuid, public.pick_outcome) from public, anon;
grant execute on function public.submit_prediction(uuid, public.pick_outcome) to authenticated;

-- ───────────────────────── Row Level Security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['teams','venues','players','league_season_rates','games','game_events','feed_health',
    'model_versions','odds_config_versions','at_bats','odds_snapshots','profiles','predictions',
    'prediction_rejections','rate_limits','settlements','point_transactions','notifications','audit_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    -- Defense in depth: clients get no direct write privileges at all.
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Public game data: readable by everyone (signed in or not).
do $$
declare t text;
begin
  foreach t in array array['teams','venues','players','league_season_rates','games','model_versions',
    'odds_config_versions','at_bats','odds_snapshots','settlements']
  loop
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t || '_read', t);
  end loop;
end $$;

create policy profiles_read on public.profiles for select to authenticated using (true);
create policy predictions_read_own on public.predictions for select to authenticated using (user_id = auth.uid());
create policy points_read_own on public.point_transactions for select to authenticated using (user_id = auth.uid());
create policy notifications_read_own on public.notifications for select to authenticated using (user_id = auth.uid());
-- game_events, feed_health, prediction_rejections, rate_limits, audit_log: no client policies (service role only).

-- ───────────────────────── Realtime ─────────────────────────
alter publication supabase_realtime add table public.games, public.at_bats, public.predictions, public.point_transactions;
