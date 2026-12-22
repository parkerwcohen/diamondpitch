-- Real MLB clubs (set by npm run seed:teams); the favorite-team picker lists only these.
alter table public.teams add column is_mlb_club boolean not null default false;
