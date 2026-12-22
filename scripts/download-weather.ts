// Usage: NODE_USE_ENV_PROXY=1 npm run weather:download -- 2023 2024 2025
// Game-time weather for every regular-season game, one schedule request per month.
// Writes data/cache/weather-<season>.json: { [gamePk]: GameWeather }. MLB data, git-ignored.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { fetchJson, parseWeather, STATSAPI_BASE, zWeather, type GameWeather } from "@dp/providers";
import { cacheDir } from "../apps/worker/src/feed-cache";

const zSchedule = z.object({
  dates: z.array(z.object({ games: z.array(z.object({ gamePk: z.number(), gameType: z.string(), weather: zWeather.optional() })) })),
});

const seasons = process.argv.slice(2).map(Number).filter(Boolean);
for (const season of seasons.length ? seasons : [2023, 2024, 2025]) {
  const out: Record<number, GameWeather> = {};
  for (let m = 3; m <= 10; m++) {
    const start = `${season}-${String(m).padStart(2, "0")}-01`;
    const end = new Date(Date.UTC(season, m, 0)).toISOString().slice(0, 10);
    const url = `${STATSAPI_BASE}/api/v1/schedule?sportId=1&gameType=R&startDate=${start}&endDate=${end}&hydrate=weather`;
    const json = zSchedule.parse(await fetchJson(url, { timeoutMs: 30_000 }));
    for (const d of json.dates) for (const g of d.games) {
      const w = parseWeather(g.weather);
      if (g.gameType === "R" && w) out[g.gamePk] = w;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  mkdirSync(cacheDir(), { recursive: true });
  writeFileSync(join(cacheDir(), `weather-${season}.json`), JSON.stringify(out));
  const vals = Object.values(out);
  console.log(`season ${season}: ${vals.length} games, ${vals.filter((w) => w.indoor).length} indoor, ${vals.filter((w) => w.tempF === null).length} without temp`);
}
