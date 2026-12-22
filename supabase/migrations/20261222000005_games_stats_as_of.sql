-- Replays are re-dated to today so they appear on the schedule. The odds model must
-- still price them with the history that existed on the ORIGINAL game date.
alter table public.games add column stats_as_of date;
comment on column public.games.stats_as_of is 'Date whose prior history the odds model uses; null = official_date (live games).';
