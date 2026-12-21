// Usage: npm run seed:league -- 2024 2025
import { makePool } from "../apps/worker/src/db.js";
import { fetchLeagueTotals, storeLeagueTotals } from "../apps/worker/src/league.js";

const seasons = process.argv.slice(2).map(Number).filter(Boolean);
const pool = makePool();
for (const season of seasons.length ? seasons : [2024, 2025]) {
  const t = await fetchLeagueTotals(season);
  await storeLeagueTotals(pool, t);
  console.log(`season ${season}: ${t.plateAppearances} PA stored`);
}
await pool.end();
