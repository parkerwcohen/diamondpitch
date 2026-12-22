-- Phase 6: notifications (preferences, web push), activity feed, reactions, watch parties with chat.
-- As before: clients never write tables directly; every write is a checked security-definer function.

-- ───────────────────────── notifications ─────────────────────────
create or replace function public.notification_types() returns text[]
language sql immutable as $$
  select array['favorite_team_starting','game_results','friend_passed_you','friend_request','friend_accepted',
               'party_invite','streak_milestone','competition_won','scoring_correction']
$$;

-- Push is on by default (it only matters once the fan turns on push on a device), except the chattiest types.
create or replace function public.notification_default(p_type text, p_channel text) returns boolean
language sql immutable as $$
  select case p_channel
    when 'in_app' then true
    when 'push' then p_type not in ('game_results','friend_passed_you')
    else false end
$$;

create table public.notification_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  in_app boolean not null,
  push boolean not null,
  email boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, type)
);

alter table public.notifications
  add column in_app boolean not null default true,
  add column push boolean not null default false,
  add column dedupe_key text;
create unique index notifications_dedupe on public.notifications (user_id, dedupe_key) where dedupe_key is not null;
create index notifications_unread on public.notifications (user_id) where read_at is null and in_app;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  failures int not null default 0,
  last_success_at timestamptz,
  created_at timestamptz not null default now()
);
create index push_subscriptions_user on public.push_subscriptions (user_id);

create table public.push_outbox (
  id bigint generated always as identity primary key,
  notification_id uuid not null references public.notifications(id) on delete cascade,
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','sent','failed','gone')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index push_outbox_pending on public.push_outbox (id) where status = 'pending';

-- Every notification passes through the fan's preferences, whoever creates it.
create or replace function public.notifications_apply_prefs() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_pref public.notification_preferences;
begin
  if exists (select 1 from public.profiles where id = new.user_id and deleted_at is not null) then return null; end if;
  select * into v_pref from public.notification_preferences where user_id = new.user_id and type = new.type;
  new.in_app := coalesce(v_pref.in_app, public.notification_default(new.type, 'in_app'));
  new.push := coalesce(v_pref.push, public.notification_default(new.type, 'push'));
  if not new.in_app and not new.push then return null; end if;
  return new;
end $$;
create trigger notifications_prefs before insert on public.notifications for each row execute function public.notifications_apply_prefs();

create or replace function public.notifications_queue_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.push then
    insert into public.push_outbox (notification_id, subscription_id)
      select new.id, s.id from public.push_subscriptions s where s.user_id = new.user_id;
  end if;
  return null;
end $$;
create trigger notifications_push after insert on public.notifications for each row execute function public.notifications_queue_push();

-- Internal helper: notify once per dedupe key.
create or replace function public.notify(p_user uuid, p_type text, p_title text, p_body text, p_data jsonb default '{}', p_dedupe text default null)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, type, title, body, data, dedupe_key)
  values (p_user, p_type, p_title, p_body, coalesce(p_data, '{}'), p_dedupe)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing;
$$;
revoke all on function public.notify(uuid, text, text, text, jsonb, text) from public, anon, authenticated;

create or replace function public.get_notifications(p_before timestamptz default null, p_limit int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true,
    'unread', (select count(*) from public.notifications where user_id = v_uid and in_app and read_at is null),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'type', n.type, 'title', n.title, 'body', n.body, 'data', n.data,
                         'read', n.read_at is not null, 'createdAt', n.created_at) order by n.created_at desc)
                       from (select * from public.notifications where user_id = v_uid and in_app and (p_before is null or created_at < p_before)
                              order by created_at desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) n), '[]'::jsonb));
end $$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.get_notification_preferences() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true,
    'pushDevices', (select count(*) from public.push_subscriptions where user_id = v_uid),
    'types', (select jsonb_agg(jsonb_build_object('type', t,
                'in_app', coalesce(p.in_app, public.notification_default(t, 'in_app')),
                'push', coalesce(p.push, public.notification_default(t, 'push')),
                'email', coalesce(p.email, public.notification_default(t, 'email'))) order by o)
              from unnest(public.notification_types()) with ordinality as x(t, o)
              left join public.notification_preferences p on p.user_id = v_uid and p.type = x.t));
end $$;

create or replace function public.set_notification_preference(p_type text, p_channel text, p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not (p_type = any(public.notification_types())) then return jsonb_build_object('ok', false, 'reason', 'type_invalid'); end if;
  if p_channel not in ('in_app','push','email') or p_enabled is null then return jsonb_build_object('ok', false, 'reason', 'channel_invalid'); end if;
  insert into public.notification_preferences (user_id, type, in_app, push, email)
  values (v_uid, p_type,
          case when p_channel = 'in_app' then p_enabled else public.notification_default(p_type, 'in_app') end,
          case when p_channel = 'push' then p_enabled else public.notification_default(p_type, 'push') end,
          case when p_channel = 'email' then p_enabled else public.notification_default(p_type, 'email') end)
  on conflict (user_id, type) do update set
    in_app = case when p_channel = 'in_app' then p_enabled else public.notification_preferences.in_app end,
    push = case when p_channel = 'push' then p_enabled else public.notification_preferences.push end,
    email = case when p_channel = 'email' then p_enabled else public.notification_preferences.email end,
    updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 or char_length(coalesce(p_p256dh, '')) not between 20 and 200
     or char_length(coalesce(p_auth, '')) not between 8 and 100 then
    return jsonb_build_object('ok', false, 'reason', 'subscription_invalid');
  end if;
  if not public.hit_rate_limit(v_uid, 'push_subscribe', 20, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  if (select count(*) from public.push_subscriptions where user_id = v_uid) >= 10 then
    delete from public.push_subscriptions where id = (select id from public.push_subscriptions where user_id = v_uid order by created_at limit 1);
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (v_uid, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = v_uid, p256dh = excluded.p256dh, auth = excluded.auth, failures = 0;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_push_subscription(p_endpoint text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  delete from public.push_subscriptions where user_id = auth.uid() and endpoint = p_endpoint;
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────── activity feed + reactions ─────────────────────────
create table public.activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('big_call','streak','competition_won','joined_league','party_won')),
  league_id uuid references public.leagues(id) on delete cascade,
  data jsonb not null default '{}',
  dedupe_key text,
  created_at timestamptz not null default now()
);
create index activity_user on public.activity (user_id, created_at desc);
create index activity_league on public.activity (league_id, created_at desc) where league_id is not null;
create unique index activity_dedupe on public.activity (user_id, dedupe_key) where dedupe_key is not null;

create or replace function public.add_activity(p_user uuid, p_type text, p_league uuid, p_data jsonb, p_dedupe text default null)
returns void language sql security definer set search_path = public as $$
  insert into public.activity (user_id, type, league_id, data, dedupe_key) values (p_user, p_type, p_league, coalesce(p_data, '{}'), p_dedupe)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing;
$$;
revoke all on function public.add_activity(uuid, text, uuid, jsonb, text) from public, anon, authenticated;

create table public.reactions (
  target_type text not null check (target_type in ('activity','message')),
  target_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null check (emoji in ('🔥','👏','😂','😮','⚾','😭')),
  created_at timestamptz not null default now(),
  primary key (target_type, target_id, user_id, emoji)
);
create index reactions_target on public.reactions (target_type, target_id);

create or replace function public.reaction_summary(p_type text, p_id uuid, p_me uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(emoji, n) from (select emoji, count(*) n from public.reactions where target_type = p_type and target_id = p_id group by emoji) x), '{}'::jsonb),
    'mine', coalesce((select jsonb_agg(emoji) from public.reactions where target_type = p_type and target_id = p_id and user_id = p_me), '[]'::jsonb))
$$;
revoke all on function public.reaction_summary(text, uuid, uuid) from public, anon, authenticated;

-- Can this fan see this activity item? (themselves, friends, or a shared league; never private or blocked fans)
create or replace function public.can_see_activity(p_viewer uuid, p_item uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.activity a join public.profiles p on p.id = a.user_id and p.deleted_at is null
     where a.id = p_item
       and (a.user_id = p_viewer
            or (not public.is_blocked_either(p_viewer, a.user_id) and (
                 (p.profile_visibility <> 'private' and public.are_friends(p_viewer, a.user_id))
                 or (a.league_id is not null and public.league_role(a.league_id, p_viewer) is not null)
                 or (a.league_id is null and p.profile_visibility <> 'private' and exists (
                       select 1 from public.league_members m1 join public.league_members m2 on m2.league_id = m1.league_id
                         join public.leagues l on l.id = m1.league_id and l.deleted_at is null
                        where m1.user_id = p_viewer and m2.user_id = a.user_id))))))
$$;
revoke all on function public.can_see_activity(uuid, uuid) from public, anon, authenticated;

create or replace function public.get_feed(p_scope text default 'friends', p_league uuid default null, p_before timestamptz default null, p_limit int default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_limit int := least(greatest(coalesce(p_limit, 30), 1), 50);
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_scope = 'league' and public.league_role(p_league, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'type', a.type, 'data', a.data, 'createdAt', a.created_at,
             'leagueName', l.name, 'isSelf', a.user_id = v_uid,
             'actor', jsonb_build_object('username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color),
             'reactions', public.reaction_summary('activity', a.id, v_uid)) order by a.created_at desc)
      from (select a.* from public.activity a join public.profiles p on p.id = a.user_id and p.deleted_at is null
             where (p_before is null or a.created_at < p_before)
               and not public.is_blocked_either(v_uid, a.user_id)
               and case when p_scope = 'league'
                        then exists (select 1 from public.league_members m where m.league_id = p_league and m.user_id = a.user_id)
                             and (a.league_id = p_league or (a.league_id is null and (p.profile_visibility <> 'private' or a.user_id = v_uid)))
                        else (a.user_id = v_uid or (public.are_friends(v_uid, a.user_id) and p.profile_visibility <> 'private'))
                             and a.league_id is null or (a.league_id is not null and a.user_id = v_uid)
                   end
             order by a.created_at desc limit v_limit) a
      join public.profiles p on p.id = a.user_id
      left join public.leagues l on l.id = a.league_id), '[]'::jsonb));
end $$;

-- ───────────────────────── watch parties ─────────────────────────
create table public.watch_parties (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  host_id uuid not null references auth.users(id),
  name text not null check (char_length(name) between 3 and 40),
  invite_code text not null unique,
  chat_enabled boolean not null default true,
  member_limit int not null default 50,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);
create index watch_parties_game on public.watch_parties (game_id);
create trigger watch_parties_updated_at before update on public.watch_parties for each row execute function public.set_updated_at();

create table public.watch_party_members (
  party_id uuid not null references public.watch_parties(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('host','member')),
  joined_at timestamptz not null default now(),
  muted_until timestamptz,
  removed_at timestamptz,
  primary key (party_id, user_id)
);
create index watch_party_members_user on public.watch_party_members (user_id);

create table public.party_messages (
  id uuid primary key default gen_random_uuid(),
  party_id uuid not null references public.watch_parties(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null default 'chat' check (kind in ('chat','system')),
  body text not null check (char_length(body) between 1 and 280),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid
);
create index party_messages_party on public.party_messages (party_id, created_at desc);

alter table public.user_reports add column message_id uuid references public.party_messages(id) on delete set null;

-- Active member's role (null if not a member or removed).
create or replace function public.party_role(p_party uuid, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.watch_party_members where party_id = p_party and user_id = p_user and removed_at is null
$$;
revoke all on function public.party_role(uuid, uuid) from public, anon, authenticated;

create or replace function public.new_party_code() returns text
language plpgsql volatile as $$
declare v text; alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  loop
    v := '';
    for i in 1..8 loop v := v || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1); end loop;
    exit when not exists (select 1 from public.watch_parties where invite_code = v) and not exists (select 1 from public.leagues where invite_code = v);
  end loop;
  return v;
end $$;
revoke all on function public.new_party_code() from public, anon, authenticated;

create or replace function public.party_system_message(p_party uuid, p_body text) returns void
language sql security definer set search_path = public as $$
  insert into public.party_messages (party_id, kind, body) values (p_party, 'system', left(p_body, 280));
$$;
revoke all on function public.party_system_message(uuid, text) from public, anon, authenticated;

create or replace function public.display_name_of(p_user uuid) returns text
language sql stable security definer set search_path = public as $$ select coalesce(display_name, 'A fan') from public.profiles where id = p_user $$;
revoke all on function public.display_name_of(uuid) from public, anon, authenticated;

-- Chat moderation. Whole words only (so "grape" and "Dickerson" are fine).
-- Slurs and hate: the message is refused. Swearing: masked. Links: refused (spam).
create or replace function public.chat_moderate(p_body text) returns jsonb
language plpgsql immutable as $$
declare
  v text := regexp_replace(btrim(coalesce(p_body, '')), '\s+', ' ', 'g');
  v_norm text;
  w text;
begin
  if char_length(v) = 0 then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
  if char_length(v) > 280 then return jsonb_build_object('ok', false, 'reason', 'too_long'); end if;
  if v ~* '(https?://|www\.|\m[a-z0-9-]+\.(com|net|org|io|gg|co|ly|me|xyz)\M)' then return jsonb_build_object('ok', false, 'reason', 'links_not_allowed'); end if;
  -- Normalize common look-alikes before checking for slurs.
  v_norm := translate(lower(v), '013457@$!', 'oieastasi');
  foreach w in array array['nigger','nigga','faggot','fag','kike','spic','chink','tranny','retard','kkk','heil hitler'] loop
    if v_norm ~ ('\m' || w || 's?\M') then return jsonb_build_object('ok', false, 'reason', 'inappropriate'); end if;
  end loop;
  foreach w in array array['fuck','fucking','fucker','shit','bitch','cunt','asshole','dick','pussy','bastard','motherfucker','whore','slut'] loop
    v := regexp_replace(v, '\m(' || w || ')(s|ed|ing)?\M', repeat('*', char_length(w)) || '\2', 'gi');
  end loop;
  return jsonb_build_object('ok', true, 'body', v);
end $$;

create or replace function public.create_watch_party(p_game uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid; v_code text; v_status text; v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  select status into v_status from public.games where id = p_game;
  if not found then return jsonb_build_object('ok', false, 'reason', 'game_not_found'); end if;
  if v_status in ('final','cancelled','postponed') then return jsonb_build_object('ok', false, 'reason', 'game_over'); end if;
  if char_length(v_name) not between 3 and 40 then return jsonb_build_object('ok', false, 'reason', 'name_invalid'); end if;
  if public.is_inappropriate(v_name) then return jsonb_build_object('ok', false, 'reason', 'inappropriate'); end if;
  if (select count(*) from public.watch_parties where host_id = v_uid and ended_at is null) >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_parties');
  end if;
  if not public.hit_rate_limit(v_uid, 'party_create', 10, interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  v_code := public.new_party_code();
  insert into public.watch_parties (game_id, host_id, name, invite_code) values (p_game, v_uid, v_name, v_code) returning id into v_id;
  insert into public.watch_party_members (party_id, user_id, role) values (v_id, v_uid, 'host');
  perform public.party_system_message(v_id, public.display_name_of(v_uid) || ' started the party.');
  return jsonb_build_object('ok', true, 'partyId', v_id, 'inviteCode', v_code);
end $$;

create or replace function public.party_preview(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v public.watch_parties; v_game jsonb;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'party_join', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select * into v from public.watch_parties where invite_code = upper(btrim(p_code));
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select jsonb_build_object('away', a.abbreviation, 'home', h.abbreviation, 'status', g.status) into v_game
    from public.games g join public.teams a on a.id = g.away_team_id join public.teams h on h.id = g.home_team_id where g.id = v.game_id;
  return jsonb_build_object('ok', true, 'partyId', v.id, 'name', v.name, 'host', public.display_name_of(v.host_id), 'game', v_game,
    'members', (select count(*) from public.watch_party_members where party_id = v.id and removed_at is null),
    'ended', v.ended_at is not null, 'isMember', public.party_role(v.id, v_uid) is not null);
end $$;

create or replace function public.join_watch_party(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v public.watch_parties; v_member public.watch_party_members;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if not public.hit_rate_limit(v_uid, 'party_join', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select * into v from public.watch_parties where invite_code = upper(btrim(p_code)) for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select * into v_member from public.watch_party_members where party_id = v.id and user_id = v_uid;
  if found and v_member.removed_at is not null then return jsonb_build_object('ok', false, 'reason', 'removed'); end if;
  if found then return jsonb_build_object('ok', true, 'partyId', v.id, 'status', 'already_member'); end if;
  if v.ended_at is not null then return jsonb_build_object('ok', false, 'reason', 'party_ended'); end if;
  if (select count(*) from public.watch_party_members where party_id = v.id and removed_at is null) >= v.member_limit then
    return jsonb_build_object('ok', false, 'reason', 'party_full');
  end if;
  insert into public.watch_party_members (party_id, user_id) values (v.id, v_uid);
  perform public.party_system_message(v.id, public.display_name_of(v_uid) || ' joined.');
  return jsonb_build_object('ok', true, 'partyId', v.id, 'status', 'joined');
end $$;

create or replace function public.leave_watch_party(p_party uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text := public.party_role(p_party, auth.uid());
begin
  if v_role is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  if v_role = 'host' then return jsonb_build_object('ok', false, 'reason', 'host_must_end'); end if;
  delete from public.watch_party_members where party_id = p_party and user_id = auth.uid();
  perform public.party_system_message(p_party, public.display_name_of(auth.uid()) || ' left.');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.get_watch_party(p_party uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_role text := public.party_role(p_party, auth.uid()); v public.watch_parties;
begin
  if v_role is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select * into v from public.watch_parties where id = p_party;
  return jsonb_build_object('ok', true, 'id', v.id, 'gameId', v.game_id, 'name', v.name, 'inviteCode', v.invite_code,
    'chatEnabled', v.chat_enabled, 'ended', v.ended_at is not null, 'myRole', v_role,
    'mutedUntil', (select muted_until from public.watch_party_members where party_id = p_party and user_id = v_uid and muted_until > now()),
    'members', (select jsonb_agg(jsonb_build_object('username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color,
                  'role', m.role, 'muted', m.muted_until > now(), 'isSelf', m.user_id = v_uid) order by m.role, p.display_name)
                from public.watch_party_members m join public.profiles p on p.id = m.user_id
               where m.party_id = p_party and m.removed_at is null));
end $$;

create or replace function public.my_watch_parties() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  return jsonb_build_object('ok', true, 'parties', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'gameId', w.game_id, 'ended', w.ended_at is not null, 'role', m.role,
             'game', jsonb_build_object('away', a.abbreviation, 'home', h.abbreviation, 'status', g.status),
             'members', (select count(*) from public.watch_party_members x where x.party_id = w.id and x.removed_at is null))
             order by w.ended_at is not null, w.created_at desc)
      from public.watch_party_members m join public.watch_parties w on w.id = m.party_id
      join public.games g on g.id = w.game_id join public.teams a on a.id = g.away_team_id join public.teams h on h.id = g.home_team_id
     where m.user_id = v_uid and m.removed_at is null and (w.ended_at is null or w.ended_at > now() - interval '7 days')), '[]'::jsonb));
end $$;

create or replace function public.send_party_message(p_party uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_role text := public.party_role(p_party, auth.uid()); v public.watch_parties; v_mod jsonb; v_id uuid;
begin
  if v_role is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select * into v from public.watch_parties where id = p_party;
  if v.ended_at is not null then return jsonb_build_object('ok', false, 'reason', 'party_ended'); end if;
  if not v.chat_enabled and v_role <> 'host' then return jsonb_build_object('ok', false, 'reason', 'chat_off'); end if;
  if exists (select 1 from public.watch_party_members where party_id = p_party and user_id = v_uid and muted_until > now()) then
    return jsonb_build_object('ok', false, 'reason', 'muted');
  end if;
  v_mod := public.chat_moderate(p_body);
  if not (v_mod->>'ok')::boolean then return v_mod; end if;
  if not public.hit_rate_limit(v_uid, 'chat', 8, interval '20 seconds') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  if exists (select 1 from public.party_messages where party_id = p_party and user_id = v_uid and body = v_mod->>'body'
               and created_at > now() - interval '30 seconds' and deleted_at is null) then
    return jsonb_build_object('ok', false, 'reason', 'duplicate');
  end if;
  insert into public.party_messages (party_id, user_id, body) values (p_party, v_uid, v_mod->>'body') returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'body', v_mod->>'body');
end $$;

create or replace function public.delete_party_message(p_message uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.party_messages;
begin
  select * into v from public.party_messages where id = p_message and deleted_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v.user_id is distinct from auth.uid() and public.party_role(v.party_id, auth.uid()) is distinct from 'host' then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  update public.party_messages set deleted_at = now(), deleted_by = auth.uid() where id = p_message;
  return jsonb_build_object('ok', true);
end $$;

-- Messages a member can see: not deleted, not from fans they blocked.
create or replace function public.get_party_messages(p_party uuid, p_before timestamptz default null, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if public.party_role(p_party, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  return jsonb_build_object('ok', true, 'messages', coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'body', m.body, 'createdAt', m.created_at, 'isSelf', m.user_id = v_uid,
             'author', case when m.user_id is not null then jsonb_build_object('username', p.username, 'displayName', p.display_name, 'avatarColor', p.avatar_color) end,
             'reactions', public.reaction_summary('message', m.id, v_uid)) order by m.created_at)
      from (select * from public.party_messages
             where party_id = p_party and deleted_at is null and (p_before is null or created_at < p_before)
               and (user_id is null or not exists (select 1 from public.blocks b where b.blocker = v_uid and b.blocked = party_messages.user_id))
             order by created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) m
      left join public.profiles p on p.id = m.user_id), '[]'::jsonb));
end $$;

create or replace function public.toggle_reaction(p_target_type text, p_target_id uuid, p_emoji text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_allowed boolean;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_emoji not in ('🔥','👏','😂','😮','⚾','😭') then return jsonb_build_object('ok', false, 'reason', 'emoji_invalid'); end if;
  if p_target_type = 'activity' then v_allowed := public.can_see_activity(v_uid, p_target_id);
  elsif p_target_type = 'message' then
    v_allowed := exists (select 1 from public.party_messages m where m.id = p_target_id and m.deleted_at is null and public.party_role(m.party_id, v_uid) is not null);
  else return jsonb_build_object('ok', false, 'reason', 'target_invalid');
  end if;
  if not v_allowed then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if not public.hit_rate_limit(v_uid, 'reaction', 60, interval '1 minute') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  delete from public.reactions where target_type = p_target_type and target_id = p_target_id and user_id = v_uid and emoji = p_emoji;
  if not found then
    insert into public.reactions (target_type, target_id, user_id, emoji) values (p_target_type, p_target_id, v_uid, p_emoji);
  end if;
  return jsonb_build_object('ok', true, 'reactions', public.reaction_summary(p_target_type, p_target_id, v_uid));
end $$;

-- Host controls.
create or replace function public.party_host_action(p_party uuid, p_action text, p_username text default null, p_minutes int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_target uuid; v_code text;
begin
  if public.party_role(p_party, v_uid) is distinct from 'host' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if p_action in ('mute','unmute','remove') then
    v_target := public.user_by_username(p_username);
    if v_target is null or public.party_role(p_party, v_target) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
    if v_target = v_uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
  end if;
  case p_action
    when 'mute' then
      update public.watch_party_members set muted_until = now() + make_interval(mins => least(greatest(coalesce(p_minutes, 10), 1), 240))
       where party_id = p_party and user_id = v_target;
      perform public.party_system_message(p_party, public.display_name_of(v_target) || ' was muted by the host.');
    when 'unmute' then
      update public.watch_party_members set muted_until = null where party_id = p_party and user_id = v_target;
    when 'remove' then
      update public.watch_party_members set removed_at = now() where party_id = p_party and user_id = v_target;
      perform public.party_system_message(p_party, public.display_name_of(v_target) || ' was removed by the host.');
    when 'chat_off' then
      update public.watch_parties set chat_enabled = false where id = p_party;
      perform public.party_system_message(p_party, 'The host turned chat off.');
    when 'chat_on' then
      update public.watch_parties set chat_enabled = true where id = p_party;
      perform public.party_system_message(p_party, 'Chat is back on.');
    when 'rotate_code' then
      update public.watch_parties set invite_code = public.new_party_code() where id = p_party returning invite_code into v_code;
      return jsonb_build_object('ok', true, 'inviteCode', v_code);
    when 'end' then
      update public.watch_parties set ended_at = coalesce(ended_at, now()) where id = p_party;
      perform public.party_system_message(p_party, 'The host ended the party.');
    else return jsonb_build_object('ok', false, 'reason', 'action_invalid');
  end case;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.invite_to_party(p_party uuid, p_username text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_target uuid := public.user_by_username(p_username); v public.watch_parties;
begin
  if public.party_role(p_party, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  if v_target is null or not public.are_friends(v_uid, v_target) then return jsonb_build_object('ok', false, 'reason', 'friends_only'); end if;
  if not public.hit_rate_limit(v_uid, 'party_invite', 30, interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  select * into v from public.watch_parties where id = p_party;
  if v.ended_at is not null then return jsonb_build_object('ok', false, 'reason', 'party_ended'); end if;
  perform public.notify(v_target, 'party_invite', 'Watch party invite',
    public.display_name_of(v_uid) || ' invited you to "' || v.name || '".', jsonb_build_object('code', v.invite_code, 'partyId', v.id),
    'party_invite:' || v.id::text);
  return jsonb_build_object('ok', true);
end $$;

-- Everyone's picks for the current at-bat, revealed only once it locks (first pitch).
-- Before that: who has picked, not what. Your own pick is always yours to see.
create or replace function public.party_picks(p_party uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_ab public.at_bats; v_revealed boolean;
begin
  if public.party_role(p_party, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select ab.* into v_ab from public.watch_parties w join public.games g on g.id = w.game_id
    join public.at_bats ab on ab.game_id = g.id and ab.at_bat_index = g.current_at_bat_index where w.id = p_party;
  if not found then return jsonb_build_object('ok', true, 'atBat', null, 'picks', '[]'::jsonb); end if;
  v_revealed := v_ab.state not in ('UPCOMING','OPEN');
  return jsonb_build_object('ok', true,
    'atBat', jsonb_build_object('id', v_ab.id, 'index', v_ab.at_bat_index, 'state', v_ab.state, 'outcome', v_ab.outcome,
               'batter', (select full_name from public.players where id = v_ab.batter_id)),
    'revealed', v_revealed,
    'picks', coalesce((select jsonb_agg(jsonb_build_object('displayName', p.display_name, 'avatarColor', p.avatar_color, 'isSelf', m.user_id = v_uid,
                 'picked', pr.id is not null and pr.status <> 'void',
                 'outcome', case when (v_revealed or m.user_id = v_uid) and pr.status <> 'void' then pr.outcome end,
                 'status', case when v_revealed then pr.status end) order by m.user_id <> v_uid, p.display_name)
               from public.watch_party_members m join public.profiles p on p.id = m.user_id
               left join public.predictions pr on pr.at_bat_id = v_ab.id and pr.user_id = m.user_id
              where m.party_id = p_party and m.removed_at is null), '[]'::jsonb));
end $$;

-- Party standings for its game: points from the ledger, and the current in-game streak (badge from 3).
create or replace function public.party_board(p_party uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_game uuid;
begin
  if public.party_role(p_party, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select game_id into v_game from public.watch_parties where id = p_party;
  return jsonb_build_object('ok', true, 'rows', coalesce((
    with members as (
      select m.user_id, p.display_name, p.avatar_color, p.username from public.watch_party_members m
        join public.profiles p on p.id = m.user_id where m.party_id = p_party and m.removed_at is null
    ), graded as (
      select pr.user_id, ab.at_bat_index, pr.status,
             sum(case when pr.status = 'lost' then 1 else 0 end) over (partition by pr.user_id order by ab.at_bat_index desc) as losses_after
        from public.predictions pr join public.at_bats ab on ab.id = pr.at_bat_id
       where pr.game_id = v_game and pr.status in ('won','lost') and pr.user_id in (select user_id from members)
    ), totals as (
      select mb.user_id, mb.display_name, mb.avatar_color, mb.username,
             coalesce((select sum(t.points) from public.point_transactions t where t.user_id = mb.user_id and t.game_id = v_game), 0)::int as points,
             (select count(*) from graded g where g.user_id = mb.user_id and g.status = 'won')::int as correct,
             (select count(*) from graded g where g.user_id = mb.user_id)::int as graded,
             (select count(*) from graded g where g.user_id = mb.user_id and g.status = 'won' and g.losses_after = 0)::int as streak
        from members mb
    )
    select jsonb_agg(jsonb_build_object('rank', rnk, 'displayName', display_name, 'avatarColor', avatar_color, 'username', username,
             'points', points, 'correct', correct, 'graded', graded, 'streak', streak, 'isSelf', user_id = v_uid) order by rnk, display_name)
      from (select *, rank() over (order by points desc) as rnk from totals) r), '[]'::jsonb));
end $$;

-- Called by the worker when a game ends: results notifications, party winners, parties close.
create or replace function public.on_game_final(p_game uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_label text; v_party record; v_winner record;
begin
  select a.abbreviation || ' ' || g.away_score || ', ' || h.abbreviation || ' ' || g.home_score into v_label
    from public.games g join public.teams a on a.id = g.away_team_id join public.teams h on h.id = g.home_team_id where g.id = p_game;
  -- Each fan who played: their game result.
  perform public.notify(x.user_id, 'game_results', 'Final: ' || coalesce(v_label, 'game over'),
            'You scored ' || x.points || ' points (' || x.correct || ' of ' || x.graded || ' correct).',
            jsonb_build_object('gameId', p_game, 'points', x.points), 'results:' || p_game::text)
    from (select pr.user_id,
                 coalesce((select sum(t.points) from public.point_transactions t where t.user_id = pr.user_id and t.game_id = p_game), 0)::int as points,
                 count(*) filter (where pr.status = 'won') as correct, count(*) filter (where pr.status in ('won','lost')) as graded
            from public.predictions pr where pr.game_id = p_game and pr.graded_at is not null group by pr.user_id) x;
  -- Watch parties: crown the winner(s), close the room.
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

-- Called by the worker when a game goes live: tell fans whose favorite team is playing (once per game).
create or replace function public.on_game_live(p_game uuid) returns void
language sql security definer set search_path = public as $$
  select public.notify(p.id, 'favorite_team_starting',
           case when p.favorite_team_id = g.home_team_id then h.name else a.name end || ' are starting!',
           a.abbreviation || ' @ ' || h.abbreviation || ' is live. Call the first at-bat.',
           jsonb_build_object('gameId', g.id), 'fav:' || g.id::text)
    from public.games g join public.teams a on a.id = g.away_team_id join public.teams h on h.id = g.home_team_id
    join public.profiles p on p.favorite_team_id in (g.home_team_id, g.away_team_id) and p.deleted_at is null
   where g.id = p_game and not g.is_replay;
$$;
revoke all on function public.on_game_live(uuid) from public, anon, authenticated;

-- Joining a league now shows up in that league's activity feed.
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
  perform public.add_activity(v_uid, 'joined_league', v_l.id, jsonb_build_object('leagueName', v_l.name), 'joined:' || v_l.id::text);
  return jsonb_build_object('ok', true, 'leagueId', v_l.id, 'status', 'joined');
end $$;

-- Report a chat message (goes to the same moderation queue).
create or replace function public.report_message(p_message uuid, p_reason text, p_details text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v public.party_messages;
begin
  select * into v from public.party_messages where id = p_message;
  if not found or v.user_id is null or public.party_role(v.party_id, v_uid) is null or v.user_id = v_uid then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if p_reason not in ('username','harassment','cheating','spam','other') then return jsonb_build_object('ok', false, 'reason', 'reason_invalid'); end if;
  if not public.hit_rate_limit(v_uid, 'report', 10, interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;
  insert into public.user_reports (reporter, reported, reason, details, message_id)
  values (v_uid, v.user_id, p_reason, left(coalesce(nullif(btrim(p_details), ''), '') || case when p_details is null or btrim(p_details) = '' then '' else E'\n' end || 'Message: ' || v.body, 500), p_message);
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────── security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['notification_preferences','push_subscriptions','push_outbox','activity','reactions','watch_parties','watch_party_members','party_messages']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke update, delete, truncate on public.notifications from anon, authenticated;

-- Realtime: members receive their party's messages; fans receive their own notifications.
create policy party_messages_members on public.party_messages for select to authenticated
  using (public.party_role(party_id, auth.uid()) is not null);
create policy watch_parties_members on public.watch_parties for select to authenticated
  using (public.party_role(id, auth.uid()) is not null);
create policy party_members_self on public.watch_party_members for select to authenticated using (user_id = auth.uid());
create policy notification_prefs_own on public.notification_preferences for select to authenticated using (user_id = auth.uid());
grant execute on function public.party_role(uuid, uuid) to authenticated; -- used by the RLS policies above; reveals only your own membership
alter publication supabase_realtime add table public.party_messages, public.notifications, public.watch_parties;

do $$
declare f text;
begin
  foreach f in array array[
    'get_notifications(timestamptz, int)', 'mark_notifications_read(uuid[])', 'get_notification_preferences()',
    'set_notification_preference(text, text, boolean)', 'save_push_subscription(text, text, text)', 'delete_push_subscription(text)',
    'get_feed(text, uuid, timestamptz, int)', 'toggle_reaction(text, uuid, text)',
    'create_watch_party(uuid, text)', 'party_preview(text)', 'join_watch_party(text)', 'leave_watch_party(uuid)', 'get_watch_party(uuid)',
    'my_watch_parties()', 'send_party_message(uuid, text)', 'delete_party_message(uuid)', 'get_party_messages(uuid, timestamptz, int)',
    'party_host_action(uuid, text, text, int)', 'invite_to_party(uuid, text)', 'party_picks(uuid)', 'party_board(uuid)',
    'join_league(text)', 'report_message(uuid, text, text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke all on function public.chat_moderate(text) from public, anon, authenticated;
