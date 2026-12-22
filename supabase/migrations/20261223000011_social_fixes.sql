-- Follow-ups to 000010 found in review before any use.

-- Members never see deleted messages, even by reading the table directly (Realtime uses this policy).
drop policy party_messages_members on public.party_messages;
create policy party_messages_members on public.party_messages for select to authenticated
  using (deleted_at is null and public.party_role(party_id, auth.uid()) is not null);

-- Picks: a 'late' or voided pick counts as no pick; nulls never leak as "picked".
-- Also returns the last finished at-bat (result + everyone's pick, right or wrong): the next
-- at-bat opens seconds after a result, so without it nobody would see who got the last one.
create or replace function public.party_ab_picks(p_party uuid, p_ab public.at_bats, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'atBat', jsonb_build_object('id', p_ab.id, 'index', p_ab.at_bat_index, 'state', p_ab.state, 'outcome', p_ab.outcome,
               'batter', (select full_name from public.players where id = p_ab.batter_id)),
    'revealed', p_ab.state not in ('UPCOMING','OPEN'),
    'picks', coalesce((select jsonb_agg(jsonb_build_object('displayName', p.display_name, 'avatarColor', p.avatar_color, 'isSelf', m.user_id = p_viewer,
                 'picked', coalesce(pr.status not in ('void','late'), false),
                 'outcome', case when (p_ab.state not in ('UPCOMING','OPEN') or m.user_id = p_viewer) and pr.status not in ('void','late') then pr.outcome end,
                 'status', case when p_ab.state not in ('UPCOMING','OPEN') and pr.status not in ('void','late') then pr.status end)
                 order by m.user_id <> p_viewer, p.display_name)
               from public.watch_party_members m join public.profiles p on p.id = m.user_id
               left join public.predictions pr on pr.at_bat_id = p_ab.id and pr.user_id = m.user_id
              where m.party_id = p_party and m.removed_at is null), '[]'::jsonb))
$$;
revoke all on function public.party_ab_picks(uuid, public.at_bats, uuid) from public, anon, authenticated;

create or replace function public.party_picks(p_party uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_game uuid; v_cur public.at_bats; v_last public.at_bats; v_out jsonb;
begin
  if public.party_role(p_party, v_uid) is null then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  select w.game_id into v_game from public.watch_parties w where w.id = p_party;
  select ab.* into v_cur from public.games g join public.at_bats ab on ab.game_id = g.id and ab.at_bat_index = g.current_at_bat_index
   where g.id = v_game and ab.state in ('UPCOMING','OPEN','LOCKED');
  select ab.* into v_last from public.at_bats ab where ab.game_id = v_game and ab.state in ('SETTLED','VOIDED') order by ab.at_bat_index desc limit 1;
  v_out := case when v_cur.id is null then jsonb_build_object('atBat', null, 'revealed', false, 'picks', '[]'::jsonb)
                else public.party_ab_picks(p_party, v_cur, v_uid) end;
  return v_out || jsonb_build_object('ok', true, 'last', case when v_last.id is null then null else public.party_ab_picks(p_party, v_last, v_uid) end);
end $$;
