# Deploying Diamond Pitch

**Nothing here has been deployed.** Each step that creates an account, costs money or goes public needs the
owner's go-ahead first. Prices below were looked up on 2026-12-24 from Supabase's docs and third-party
comparisons. Check the live pricing pages before paying for anything.

## Blocker for a commercial launch

The game runs on the free MLB Stats API and Baseball Savant, which are **not licensed for commercial use**.
A private beta for friends is a gray area; a public or commercial launch needs a licensed feed
(see `docs/DATA_PROVIDERS.md`). No logos, player photos or video are used anywhere.

## The three pieces

| Piece | Where | Why there |
|---|---|---|
| Database, sign-in, live updates | Supabase (production project) | Already built on it: RLS, Auth, Realtime |
| Website (Next.js PWA) | Vercel | Built for Next.js; the free Hobby plan is for non-commercial use only |
| Worker (live feed, grading, push, jobs) | A small always-on server (Render, Fly.io or Railway) | It runs all day and holds a database connection, which Vercel functions can't do |

## Rough monthly cost

- **Free private beta (up to ~200 people watching live at once):** Supabase Free + Vercel Hobby + a ~$6–7
  worker = about **$7/month**. Supabase pauses free projects after a week of inactivity.
- **Ready for 10,000 fans:** Supabase Pro $25 + bigger database compute (Small $15 to Medium $60) + worker
  ~$7 + Vercel Pro $20 if commercial = roughly **$70–110/month**, plus realtime overage (below).

### Realtime is the part that grows with fans

Supabase counts each live update **once per phone that receives it**, and limits how many phones can be
connected:

- Free: 200 connections. Pro: 500 (with the spend cap on) or up to 10,000 (spend cap off; extra
  connections are $10 per 1,000 at peak).
- Messages: Pro includes 5 million a month, then $2.50 per million. A game watched by 10,000 phones sends
  about 3–4 updates per at-bat, so roughly 2–3 million messages per game.
- **Per-second cap:** Pro allows up to 2,500 messages per second. One update to 10,000 phones is 10,000
  messages at once, which goes over that cap. Over it, Supabase drops connections and phones reconnect. The
  app still works (it reloads on reconnect, and a slow poll runs as a backup), but updates will lag.
  **Before going past ~2,000 live viewers on one game, ask Supabase about Team or Enterprise limits, or
  serve the live game state from a cached endpoint instead.** This was not testable locally (the local
  stack has no quotas).

## Steps (when approved)

1. **Supabase:** create the production project (pick a US East region, near the feed and most fans). Turn on
   2FA for everyone with dashboard access. Then link the project and push the database:
   ```bash
   npx supabase link --project-ref <ref>
   ```
   ```bash
   npx supabase db push
   ```
   Then load the teams and the league-average rates the odds need (the worker refuses to price without
   them), with `DATABASE_URL` pointing at the production database:
   ```bash
   npm run seed:teams
   ```
   ```bash
   npm run seed:league
   ```
   In Auth settings: set the site URL to the real domain, turn on anonymous sign-ins, set up the email-code
   templates from `supabase/templates/`, and set up a real SMTP sender (Supabase's built-in one is for
   testing only).
2. **Vercel:** import the repo, set the root directory to `apps/web`, and add these environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: from the Supabase API settings
   - `SUPABASE_SERVICE_ROLE_KEY`: **secret**, server only (account delete, admin suspend)
   - `NEXT_PUBLIC_SITE_URL`: the real https address (share links)
   - `NEXT_PUBLIC_VAPID_PUBLIC_KEY`: only if push is on
   - `NEXT_PUBLIC_AUTH_PROVIDERS`: leave empty until Google/Apple are set up
3. **Worker host:** run `npm ci`, then start it with:
   ```bash
   npm run worker -- serve
   ```
   It follows every game that starts in the next 45 minutes, grades picks, sends push, carries out admin
   voids, and freezes competitions every 15 minutes. Environment:
   - `DATABASE_URL`: **secret**, the Supabase *direct* or *session pooler* connection (not the transaction
     pooler: the worker uses advisory locks)
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (**secret**), `VAPID_SUBJECT`: optional; generate with
     `npm run worker -- vapid-keys`
   - `NODE_USE_ENV_PROXY=1` only if the host routes traffic through a proxy
4. **Nightly job** (worker host's cron, or a second process), checking points against the ledger:
   ```bash
   npm run worker -- reconcile
   ```
   It exits with an error if anything disagrees. Hook that to an alert email.
5. **First admin:** sign up in the app, choose a username, then on the worker host run:
   ```bash
   npm run worker -- grant-admin --user <username> --role admin
   ```
6. **Smoke test** on the real site: guest pick on a live game, watch it settle, check `/admin` opens only for
   the admin, and check the security headers (the e2e header test can point at the real URL).

## Never commit

`.env.local`, the service role key, the database password, the VAPID private key, or anything in
`data/cache/` (MLB data). The repo is public.
