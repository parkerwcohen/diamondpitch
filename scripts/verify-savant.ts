// Usage: NODE_USE_ENV_PROXY=1 npm run savant:verify -- 2023 2024 2025
// Compares downloaded plate appearances with MLB's official season totals, so a
// missing event code, a skipped date range or a truncated chunk cannot go unnoticed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlateAppearance } from "@dp/baseball";
import { cacheDir } from "../apps/worker/src/feed-cache";
import { fetchLeagueTotals } from "../apps/worker/src/league";

let failed = false;
const seasons = process.argv.slice(2).map(Number).filter(Boolean);
for (const season of seasons.length ? seasons : [2023, 2024, 2025]) {
  const pas: PlateAppearance[] = JSON.parse(readFileSync(join(cacheDir(), "savant", `pa-${season}.json`), "utf8"));
  const code = (...c: string[]) => pas.filter((p) => c.includes(p.eventCode)).length;
  const t = await fetchLeagueTotals(season);
  const rows: Array<[string, number, number]> = [
    // MLB does not count a PA cut short by a baserunning out; Statcast records it as truncated_pa.
    ["PA (excl truncated)", pas.length - code("truncated_pa"), t.plateAppearances],
    ["K", code("strikeout", "strikeout_double_play", "strikeout_triple_play"), t.strikeOuts],
    ["BB (incl IBB)", code("walk", "intent_walk"), t.baseOnBalls],
    ["H (incl HR)", code("single", "double", "triple", "home_run"), t.hits],
    ["HR", code("home_run"), t.homeRuns],
    ["HBP", code("hit_by_pitch"), t.hitByPitch],
    ["SF", code("sac_fly", "sac_fly_double_play"), t.sacFlies],
    ["SH", code("sac_bunt", "sac_bunt_double_play"), t.sacBunts],
  ];
  console.log(`season ${season}`);
  for (const [label, ours, official] of rows) {
    const diff = official ? (ours - official) / official : 0;
    const ok = ours === official; // exact: verified for 2024 and 2025
    if (!ok) failed = true;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${label.padEnd(20)} ours ${String(ours).padStart(7)}  official ${String(official).padStart(7)}  (${(diff * 100).toFixed(3)}%)`);
  }
}
process.exit(failed ? 1 : 0);
