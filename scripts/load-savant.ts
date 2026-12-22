// Usage: npm run savant:load -- 2023 2024 2025
// Loads data/cache/savant/pa-<season>.json into public.plate_appearances (idempotent upsert).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlateAppearance } from "@dp/baseball";
import { makePool } from "../apps/worker/src/db";
import { cacheDir } from "../apps/worker/src/feed-cache";

const COLS = [
  "game_pk", "at_bat_number", "game_date", "season", "batter_id", "pitcher_id", "stand", "p_throws", "home_team",
  "away_team", "inning", "top_bottom", "outs", "bases", "event_code", "cls", "times_through_order", "launch_speed",
  "launch_angle", "xba", "xslg", "barrel",
] as const;
const TYPES = ["bigint", "int", "date", "int", "int", "int", "text", "text", "text", "text", "int", "text", "int", "int", "text", "text", "int", "real", "real", "real", "real", "boolean"];
const row = (p: PlateAppearance) => [
  p.gamePk, p.atBatNumber, p.gameDate, p.season, p.batterId, p.pitcherId, p.stand, p.pThrows, p.homeTeam,
  p.awayTeam, p.inning, p.topBottom, p.outs, p.bases, p.eventCode, p.cls, p.timesThroughOrder, p.launchSpeed,
  p.launchAngle, p.xba, p.xslg, p.barrel,
];

const placeholders = COLS.map((_, c) => "$" + (c + 1) + "::" + TYPES[c] + "[]").join(",");
const updates = COLS.slice(2).map((c) => `${c} = excluded.${c}`).join(", ");
const sql = `insert into public.plate_appearances (${COLS.join(",")})
  select * from unnest(${placeholders})
  on conflict (game_pk, at_bat_number) do update set ${updates}, loaded_at = now()`;

const seasons = process.argv.slice(2).map(Number).filter(Boolean);
const pool = makePool();
for (const season of seasons.length ? seasons : [2023, 2024, 2025]) {
  const file = join(cacheDir(), "savant", `pa-${season}.json`);
  if (!existsSync(file)) throw new Error(`missing ${file}: run npm run savant:download -- ${season}`);
  const pas: PlateAppearance[] = JSON.parse(readFileSync(file, "utf8"));
  const t0 = Date.now();
  for (let i = 0; i < pas.length; i += 5000) {
    const batch = pas.slice(i, i + 5000).map(row);
    await pool.query(sql, COLS.map((_, c) => batch.map((r) => r[c]))); // one array per column
  }
  const n = await pool.query(`select count(*)::int as n from public.plate_appearances where season = $1`, [season]);
  console.log(`season ${season}: ${pas.length} PAs upserted, ${n.rows[0].n} in table (${Date.now() - t0} ms)`);
}
await pool.end();
