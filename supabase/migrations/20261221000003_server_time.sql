-- Clients use this to correct countdown displays for device clock drift.
-- (Display only: locking and grading never use the client's clock.)
create or replace function public.server_now() returns timestamptz
language sql stable as $$ select now() $$;
grant execute on function public.server_now() to anon, authenticated;
