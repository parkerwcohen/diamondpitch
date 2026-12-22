// Usage:
//   npm run backtest -- --season 2025 --model v1            evaluate on a held-out season, write docs/backtests/
//   npm run backtest -- --season 2024 --model v1 --tune     tune parameters on a season (never the test season)
//   add --save to record the report and validated flag in model_versions (local DB)
// Needs data/cache/savant/pa-<season>.json and pa-<season-1>.json (npm run savant:download).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlateAppearance } from "@dp/baseball";
import type { GameWeather } from "@dp/providers";
import {
  buildFeatureSet,
  checkCriteria,
  evaluate,
  leagueBaseline,
  MODEL_PARAMS,
  v1Probabilities,
  type BacktestMetrics,
  type RawProbabilities,
  type V1Features,
  type V1Params,
} from "@dp/odds";
import { cacheDir } from "../apps/worker/src/feed-cache";
import { calibrationSvg, markdownReport } from "./backtest-report";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const season = Number(arg("season") ?? 2025);
const modelName = arg("model") ?? "v1";
const modelParams = MODEL_PARAMS[modelName];
if (!modelParams) throw new Error(`unknown model ${modelName} (available: ${Object.keys(MODEL_PARAMS).join(", ")})`);

function loadSeason(s: number): PlateAppearance[] {
  const file = join(cacheDir(), "savant", `pa-${s}.json`);
  if (!existsSync(file)) throw new Error(`missing ${file}: run npm run savant:download -- ${s}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

const t0 = Date.now();
const prior = loadSeason(season - 1);
const test = loadSeason(season);
function loadWeather(s: number): Record<string, GameWeather> {
  const file = join(cacheDir(), `weather-${s}.json`);
  if (!existsSync(file)) {
    console.warn(`no ${file}: weather adjustments off (npm run weather:download -- ${s})`);
    return {};
  }
  return JSON.parse(readFileSync(file, "utf8"));
}
const weather = loadWeather(season);
const features = buildFeatureSet(prior, test, (pa) => weather[pa.gamePk] ?? null);
console.log(`season ${season}: ${test.length} PAs, prior ${prior.length}; features in ${Date.now() - t0} ms`);

const predictAll = (f: V1Features[], p: V1Params): RawProbabilities[] => f.map((x) => v1Probabilities(x, p).raw);

function logLossOnly(p: V1Params): number {
  let ll = 0;
  for (let i = 0; i < test.length; i++) {
    const raw = v1Probabilities(features[i]!, p).raw as unknown as Record<string, number>;
    ll -= Math.log(Math.max(1e-12, raw[test[i]!.cls]!));
  }
  return ll / test.length;
}

if (flag("tune")) {
  // Coordinate descent on log loss. Grids are coarse on purpose: robust, explainable values.
  const K = [5, 10, 25, 50, 100, 200, 400, 800, 1600, 3200];
  const KP = [100, 300, 1000, 3000, 10000, 1e9];
  const WP = [0.2, 0.4, 0.6, 0.8, 1.0];
  const KPARK = [300, 1000, 3000, 10000, 30000, 1e9];
  const KSTATE = [0, 10, 30, 100, 300, 1000, 3000, 10000, 1e9];
  let best: V1Params = structuredClone(modelParams);
  let bestLl = logLossOnly(best);
  console.log(`start ${bestLl.toFixed(6)}`);
  const tryParam = (label: string, values: number[], set: (p: V1Params, v: number) => void) => {
    for (const v of values) {
      const cand = structuredClone(best);
      set(cand, v);
      const ll = logLossOnly(cand);
      if (ll < bestLl - 1e-7) {
        best = cand;
        bestLl = ll;
        console.log(`  ${label}=${v} -> ${ll.toFixed(6)}`);
      }
    }
  };
  const tuneBase = !best.adj; // v1: tune the core; v1.1: keep v1's core and tune only the new adjustments
  for (let round = 1; round <= 3; round++) {
    const before = bestLl;
    if (best.adj) {
      tryParam("tempHr", [0, 0.005, 0.01, 0.015, 0.02, 0.03], (p, v) => (p.adj!.tempHr = v));
      tryParam("windHr", [0, 0.005, 0.01, 0.02, 0.03, 0.04], (p, v) => (p.adj!.windHr = v));
      tryParam("tempHit", [0, 0.001, 0.002, 0.004, 0.006], (p, v) => (p.adj!.tempHit = v));
      tryParam("kContact", [50, 100, 200, 400, 800], (p, v) => (p.adj!.kContact = v));
      tryParam("barrelHr", [0, 0.25, 0.5, 0.75, 1, 1.5], (p, v) => (p.adj!.barrelHr = v));
      tryParam("xbaHit", [0, 0.25, 0.5, 0.75, 1, 1.5], (p, v) => (p.adj!.xbaHit = v));
    }
    if (!tuneBase) {
      console.log(`round ${round}: ${bestLl.toFixed(6)}`);
      if (before - bestLl < 1e-6) break;
      continue;
    }
    tryParam("wPrev", WP, (p, v) => (p.wPrev = v));
    for (let c = 0; c < 6; c++) tryParam(`k[${c}]`, K, (p, v) => (p.k[c] = v));
    for (let c = 0; c < 6; c++) tryParam(`kPlatoon[${c}]`, KP, (p, v) => (p.kPlatoon[c] = v));
    tryParam("kPark", KPARK, (p, v) => (p.kPark = v));
    tryParam("kState", KSTATE, (p, v) => (p.kState = v));
    console.log(`round ${round}: ${bestLl.toFixed(6)}`);
    if (before - bestLl < 1e-6) break;
  }
  const out = join(cacheDir(), `tuned-${modelName}-${season}.json`);
  writeFileSync(out, JSON.stringify({ season, logLoss: bestLl, params: best }, null, 2));
  console.log(JSON.stringify(best));
  console.log(`saved ${out} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  process.exit(0);
}

const params = modelParams;
const base = leagueBaseline(prior);
const baseline: BacktestMetrics = evaluate("baseline", test, test.map(() => base));
const model = evaluate(params.name, test, predictAll(features, params));
const criteria = checkCriteria(model, baseline);
// A challenger must also beat the current model (v1) to be adopted.
const incumbent = params.name === "v1" ? null : evaluate("v1", test, predictAll(features, MODEL_PARAMS.v1!));
if (incumbent) {
  criteria.push({
    id: "beatsBaselineLogLoss",
    description: "challenger: log loss lower than v1",
    pass: model.logLoss < incumbent.logLoss,
    detail: `${model.logLoss.toFixed(5)} vs ${incumbent.logLoss.toFixed(5)}`,
  });
}
const passed = criteria.every((c) => c.pass);

const docsDir = join(process.cwd(), "docs", "backtests");
mkdirSync(docsDir, { recursive: true });
const stem = `${params.name}-${season}`;
writeFileSync(join(docsDir, `${stem}-calibration.svg`), calibrationSvg(model));
const report = {
  season,
  tunedOn: `${season - 1} regular season (parameters in packages/odds/src/model-v1.ts)`,
  params,
  model,
  baseline,
  criteria,
  svgFile: `${stem}-calibration.svg`,
  generatedAt: new Date().toISOString(),
};
writeFileSync(join(docsDir, `${stem}.md`), markdownReport(report));

for (const c of criteria) console.log(`${c.pass ? "pass" : "FAIL"}  ${c.description}\n      ${c.detail}`);
console.log(`log loss ${model.logLoss.toFixed(5)} (baseline ${baseline.logLoss.toFixed(5)}), Brier ${model.brier.toFixed(5)} (baseline ${baseline.brier.toFixed(5)})`);
console.log(`${passed ? "PASS" : "FAIL"}: report in docs/backtests/${stem}.md (${((Date.now() - t0) / 1000).toFixed(1)} s)`);

if (flag("save")) {
  const { makePool } = await import("../apps/worker/src/db");
  const pool = makePool();
  const summary = { ...report, model: { ...model }, baseline: { logLoss: baseline.logLoss, brier: baseline.brier } };
  await pool.query(
    `insert into public.model_versions (name, description, params, validated, backtest_report)
     values ($1, $2, $3::jsonb, $4, $5::jsonb)
     on conflict (name) do update set params = excluded.params, validated = excluded.validated,
       backtest_report = excluded.backtest_report, description = excluded.description, updated_at = now()`,
    [
      params.name,
      "Player-specific: batter vs pitcher hand + pitcher vs batter side, empirical-Bayes shrinkage, odds-ratio combine, park and base/out factors.",
      JSON.stringify(params),
      passed,
      JSON.stringify(summary),
    ],
  );
  await pool.end();
  console.log(`saved to model_versions (validated=${passed})`);
}
