// Usage: NODE_USE_ENV_PROXY=1 npm run savant:download -- 2024 2025
// Downloads regular-season Statcast plate appearances in small date chunks (Savant
// caps a query near 25k pitch rows), keeps only PA-ending rows, and writes
// data/cache/savant/pa-<season>.json. Chunks are cached so a rerun resumes.
// MLB data: personal / non-commercial use only. data/cache is git-ignored.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlateAppearance } from "@dp/baseball";
import { SAVANT_ROW_CAP, savantCsvToPlateAppearances, savantCsvUrl, sortPlateAppearances } from "@dp/providers";
import { cacheDir } from "../apps/worker/src/feed-cache";

const CHUNK_DAYS = 18; // ~15k PA rows, under the cap
const PAUSE_MS = 1500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

async function fetchText(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "diamond-pitch-research/0.1" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      if (attempt >= 4) throw e;
      console.warn(`  retry ${attempt} after ${(e as Error).message}`);
      await sleep(5000 * attempt);
    }
  }
}

async function chunk(season: number, from: string, to: string, dir: string): Promise<PlateAppearance[]> {
  const file = join(dir, `${from}_${to}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const t0 = Date.now();
  const text = await fetchText(savantCsvUrl(from, to, season));
  const r = savantCsvToPlateAppearances(text);
  if (r.pitchRows >= SAVANT_ROW_CAP * 0.95 && from !== to) {
    // Too close to the cap: rows may be missing. Split and retry.
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    const mid = addDays(from, Math.floor(days / 2));
    console.log(`  ${from}..${to} hit ${r.pitchRows} rows, splitting`);
    return [...(await chunk(season, from, mid, dir)), ...(await chunk(season, addDays(mid, 1), to, dir))];
  }
  if (r.pitchRows >= SAVANT_ROW_CAP * 0.95) throw new Error(`single day ${from} at row cap`);
  writeFileSync(file, JSON.stringify(r.pas));
  console.log(`  ${from}..${to}: ${r.pitchRows} pitches, ${r.pas.length} PAs, skipped ${r.skipped} (${Date.now() - t0} ms)`);
  await sleep(PAUSE_MS);
  return r.pas;
}

const seasons = process.argv.slice(2).map(Number).filter(Boolean);
for (const season of seasons.length ? seasons : [2024, 2025]) {
  const dir = join(cacheDir(), "savant", String(season));
  mkdirSync(dir, { recursive: true });
  const all: PlateAppearance[] = [];
  // Opening series abroad start mid/late March; the regular season ends by Oct 1.
  for (let from = `${season}-03-15`; from <= `${season}-10-01`; from = addDays(from, CHUNK_DAYS)) {
    const to = addDays(from, CHUNK_DAYS - 1);
    all.push(...(await chunk(season, from, to, dir)));
  }
  const seen = new Set<string>();
  const unique = all.filter((p) => {
    const k = `${p.gamePk}:${p.atBatNumber}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  sortPlateAppearances(unique);
  writeFileSync(join(cacheDir(), "savant", `pa-${season}.json`), JSON.stringify(unique));
  console.log(`season ${season}: ${unique.length} PAs (${all.length - unique.length} duplicates dropped)`);
}
