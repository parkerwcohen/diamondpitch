-- Phase 3: historical plate appearances (Baseball Savant) for the odds model.
-- Server-only: RLS on, no policies, and no grants to anon/authenticated.
create table public.plate_appearances (
  game_pk bigint not null,
  at_bat_number int not null,
  game_date date not null,
  season int not null,
  batter_id int not null,            -- MLBAM id (players.provider_id)
  pitcher_id int not null,
  stand text not null check (stand in ('L','R')),
  p_throws text not null check (p_throws in ('L','R')),
  home_team text not null,
  away_team text not null,
  inning int,
  top_bottom text,
  outs int,
  bases int,                         -- bitmask 1=1st 2=2nd 4=3rd
  event_code text not null,
  cls text not null check (cls in ('STRIKEOUT','WALK','IN_PLAY_OUT','HIT','HOME_RUN','VOID')),
  times_through_order int,
  launch_speed real,
  launch_angle real,
  xba real,
  xslg real,
  barrel boolean not null default false,
  source text not null default 'savant',
  loaded_at timestamptz not null default now(),
  primary key (game_pk, at_bat_number)
);
create index plate_appearances_batter_idx on public.plate_appearances (batter_id, season, game_date);
create index plate_appearances_pitcher_idx on public.plate_appearances (pitcher_id, season, game_date);
create index plate_appearances_season_idx on public.plate_appearances (season, game_date);

alter table public.plate_appearances enable row level security;
revoke all on public.plate_appearances from anon, authenticated;

insert into public.model_versions (name, description, params, validated)
values ('v1',
        'Player-specific: batter vs pitcher hand + pitcher vs batter side, empirical-Bayes shrinkage, odds-ratio combine, park and base/out factors. Unvalidated until npm run backtest -- --save passes.',
        '{}'::jsonb, false)
on conflict (name) do nothing;
