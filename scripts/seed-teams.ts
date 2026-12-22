// Usage: NODE_USE_ENV_PROXY=1 npm run seed:teams
// All 30 MLB clubs (names and abbreviations only: no logos), so fans can pick a favorite.
import { z } from "zod";
import { fetchJson, STATSAPI_BASE } from "@dp/providers";
import { makePool } from "../apps/worker/src/db";

const zTeams = z.object({ teams: z.array(z.object({ id: z.number(), abbreviation: z.string(), name: z.string(), teamName: z.string() })) });
const season = Number(process.argv[2] ?? new Date().getFullYear());
const { teams } = zTeams.parse(await fetchJson(`${STATSAPI_BASE}/api/v1/teams?sportId=1&season=${season}`));
if (teams.length !== 30) throw new Error(`expected 30 MLB teams, got ${teams.length}`);
const pool = makePool();
for (const t of teams) {
  await pool.query(
    `insert into public.teams (provider_id, abbreviation, name, short_name, is_mlb_club) values ($1,$2,$3,$4,true)
     on conflict (provider, provider_id) do update set abbreviation = excluded.abbreviation, name = excluded.name,
       short_name = excluded.short_name, is_mlb_club = true`,
    [String(t.id), t.abbreviation, t.name, t.teamName],
  );
}
console.log(`${teams.length} teams upserted for ${season}`);
await pool.end();
