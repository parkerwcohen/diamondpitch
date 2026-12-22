-- Share cards: a frozen snapshot the fan chose to share. The public image only ever shows the snapshot,
-- so a card can't be forged (it's created by a checked function) and never leaks anything else.
create table public.share_cards (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('call','game','streak','season')),
  ref text,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create unique index share_cards_once on public.share_cards (user_id, kind, coalesce(ref, ''));
alter table public.share_cards enable row level security;
revoke all on public.share_cards from anon, authenticated;

create or replace function public.new_card_id() returns text language plpgsql volatile as $$
declare v text; a constant text := 'abcdefghijkmnpqrstuvwxyz23456789';
begin
  loop
    v := '';
    for i in 1..10 loop v := v || substr(a, 1 + floor(random() * length(a))::int, 1); end loop;
    exit when not exists (select 1 from public.share_cards where id = v);
  end loop;
  return v;
end $$;
revoke all on function public.new_card_id() from public, anon, authenticated;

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
             'graded', (select count(*) from public.predictions p where p.user_id = v_uid and p.game_id = g.id and p.status in ('won','lost')))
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
  else
    return jsonb_build_object('ok', false, 'reason', 'kind_invalid');
  end if;
  if v_data is null then return jsonb_build_object('ok', false, 'reason', 'nothing_to_share'); end if;
  if not public.hit_rate_limit(v_uid, 'share_card', 60, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  v_data := v_data || jsonb_build_object('name', v_name);
  -- Calls and games never change once made: reuse the card. Streak and season cards refresh.
  insert into public.share_cards (id, user_id, kind, ref, data) values (public.new_card_id(), v_uid, p_kind, v_ref, v_data)
  on conflict (user_id, kind, coalesce(ref, '')) do update
    set data = case when excluded.kind in ('streak','season','game') then excluded.data else public.share_cards.data end, created_at = now()
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Anyone with the link can see the card (that's the point of sharing it).
create or replace function public.get_share_card(p_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('ok', true, 'kind', c.kind, 'data', c.data, 'createdAt', c.created_at)
                     from public.share_cards c join public.profiles p on p.id = c.user_id and p.deleted_at is null where c.id = p_id),
                  jsonb_build_object('ok', false, 'reason', 'not_found'));
$$;

revoke all on function public.create_share_card(text, text) from public, anon;
grant execute on function public.create_share_card(text, text) to authenticated;
revoke all on function public.get_share_card(text) from public;
grant execute on function public.get_share_card(text) to anon, authenticated;
