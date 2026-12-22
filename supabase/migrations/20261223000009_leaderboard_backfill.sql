-- Fill leaderboards from existing history (predictions + ledger). Safe to re-run: existing rows are kept.
insert into public.leaderboard_entries (period_type, period_start, user_id, points, graded, correct)
select period_type, period_start, user_id, points, graded, correct from public.leaderboard_source
on conflict (period_type, period_start, user_id) do nothing;
