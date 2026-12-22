import { OUTCOMES, PA_CLASSES, type Outcome, type PaClass, type PlateAppearance } from "@dp/baseball";
import { classIndex, total, type V1Features } from "./model-v1";
import { DEFAULT_ODDS_CONFIG, price, type OddsConfig, type RawProbabilities } from "./pricing";
import { buildV1Features, CountsStore, queryForPa } from "./v1-features";

/**
 * Leak-free feature set for one season: PAs are processed one game DATE at a time;
 * every PA on a date sees only PAs from earlier dates (and the full prior seasons).
 */
export function buildFeatureSet(
  prior: PlateAppearance[],
  season: PlateAppearance[],
  weatherFor: (pa: PlateAppearance) => V1Features["weather"] = () => null,
): V1Features[] {
  const store = new CountsStore();
  store.addAll(prior);
  const out: V1Features[] = new Array(season.length);
  let i = 0;
  while (i < season.length) {
    const date = season[i]!.gameDate;
    let j = i;
    while (j < season.length && season[j]!.gameDate === date) j++;
    if (j < season.length && season[j]!.gameDate < date) throw new Error("season PAs must be sorted by date");
    for (let x = i; x < j; x++) out[x] = freeze(buildV1Features(store.get, { ...queryForPa(season[x]!), weather: weatherFor(season[x]!) }));
    for (let x = i; x < j; x++) store.add(season[x]!);
    i = j;
  }
  return out;
}

/** Current-season count arrays are live objects in the store: copy them. */
function freeze(f: V1Features): V1Features {
  const cp = (a: number[]) => a.slice();
  return {
    ...f,
    batter: { split: { cur: cp(f.batter.split.cur), prev: f.batter.split.prev }, all: { cur: cp(f.batter.all.cur), prev: f.batter.all.prev } },
    pitcher: { split: { cur: cp(f.pitcher.split.cur), prev: f.pitcher.split.prev }, all: { cur: cp(f.pitcher.all.cur), prev: f.pitcher.all.prev } },
    contact: f.contact
      ? { batter: { cur: cp(f.contact.batter.cur), prev: f.contact.batter.prev }, pitcher: { cur: cp(f.contact.pitcher.cur), prev: f.contact.pitcher.prev }, league: cp(f.contact.league) }
      : null,
  };
}

export interface CalibrationBin {
  n: number;
  meanPredicted: number;
  observed: number;
}

export interface ClassMetrics {
  meanPredicted: number;
  observed: number;
  brier: number; // one-vs-rest
  ece: number; // expected calibration error over 10 quantile bins
  bins: CalibrationBin[];
}

export interface OutcomeEv {
  /** Average points per counted pick if a user always picked this outcome. */
  actual: number;
  /** What the model expected (p × points), averaged. */
  expected: number;
  /** Share of PAs where the multiplier hit the cap/floor. */
  clampedShare: number;
}

export interface BacktestMetrics {
  model: string;
  n: number;
  nNonVoid: number;
  logLoss: number;
  brier: number; // multi-class, sum over 6 classes
  perClass: Record<PaClass, ClassMetrics>;
  ev: Record<Outcome, OutcomeEv>;
}

const EPS = 1e-12;

export function evaluate(
  model: string,
  pas: PlateAppearance[],
  preds: RawProbabilities[],
  cfg: OddsConfig = DEFAULT_ODDS_CONFIG,
): BacktestMetrics {
  if (pas.length !== preds.length || pas.length === 0) throw new Error("need one prediction per PA");
  const n = pas.length;
  let ll = 0;
  let brier = 0;
  const per = PA_CLASSES.map(() => ({ sumP: 0, sumY: 0, brier: 0 }));
  const evAcc = OUTCOMES.map(() => ({ actual: 0, expected: 0, clamped: 0 }));
  let nNonVoid = 0;
  for (let i = 0; i < n; i++) {
    const pa = pas[i]!;
    const p = preds[i]! as unknown as Record<string, number>;
    const y = classIndex(pa.cls);
    ll -= Math.log(Math.max(EPS, p[PA_CLASSES[y]!]!));
    PA_CLASSES.forEach((c, k) => {
      const yk = k === y ? 1 : 0;
      const pc = p[c]!;
      const d = pc - yk;
      const acc = per[k]!;
      brier += d * d;
      acc.sumP += pc;
      acc.sumY += yk;
      acc.brier += d * d;
    });
    if (pa.cls !== "VOID") {
      nNonVoid++;
      const priced = price(preds[i]!, cfg);
      OUTCOMES.forEach((o, k) => {
        const pts = priced.points[o];
        const e = evAcc[k]!;
        if (pa.cls === o) e.actual += pts;
        e.expected += priced.probabilities[o] * pts;
        const m = cfg.rewardFactor / priced.probabilities[o];
        if (m >= cfg.maxMultiplier || m <= cfg.minMultiplier) e.clamped++;
      });
    }
  }
  const perClass = {} as Record<PaClass, ClassMetrics>;
  PA_CLASSES.forEach((c, k) => {
    const bins = calibrationBins(preds.map((p) => p[c as keyof RawProbabilities]), pas.map((pa) => (pa.cls === c ? 1 : 0)));
    const acc = per[k]!;
    perClass[c] = {
      meanPredicted: acc.sumP / n,
      observed: acc.sumY / n,
      brier: acc.brier / n,
      ece: bins.reduce((a, b) => a + (b.n / n) * Math.abs(b.meanPredicted - b.observed), 0),
      bins,
    };
  });
  const ev = {} as Record<Outcome, OutcomeEv>;
  OUTCOMES.forEach((o, k) => {
    const e = evAcc[k]!;
    ev[o] = {
      actual: e.actual / Math.max(1, nNonVoid),
      expected: e.expected / Math.max(1, nNonVoid),
      clampedShare: e.clamped / Math.max(1, nNonVoid),
    };
  });
  return { model, n, nNonVoid, logLoss: ll / n, brier: brier / n, perClass, ev };
}

/** Equal-count bins by predicted probability. */
export function calibrationBins(pred: number[], y: number[], nBins = 10): CalibrationBin[] {
  const idx = pred.map((_, i) => i).sort((a, b) => pred[a]! - pred[b]!);
  const bins: CalibrationBin[] = [];
  for (let b = 0; b < nBins; b++) {
    const lo = Math.floor((b * idx.length) / nBins);
    const hi = Math.floor(((b + 1) * idx.length) / nBins);
    if (hi <= lo) continue;
    let sp = 0;
    let sy = 0;
    for (let x = lo; x < hi; x++) {
      sp += pred[idx[x]!]!;
      sy += y[idx[x]!]!;
    }
    bins.push({ n: hi - lo, meanPredicted: sp / (hi - lo), observed: sy / (hi - lo) });
  }
  return bins;
}

/**
 * Validation criteria — fixed before looking at the test season.
 * A model is marked validated only if ALL pass on a held-out season.
 */
export const PASS_CRITERIA = {
  beatsBaselineLogLoss: "log loss lower than the league-average baseline",
  beatsBaselineBrier: "Brier score lower than the league-average baseline",
  calibrationInTheLarge: "every class: |mean predicted − observed| ≤ 0.005",
  ece: "every class: expected calibration error (10 bins) ≤ 0.01",
  ev: "every outcome: actual points per counted pick within 9 ± 0.5",
} as const;

export interface CriterionResult {
  id: keyof typeof PASS_CRITERIA;
  description: string;
  pass: boolean;
  detail: string;
}

export function checkCriteria(m: BacktestMetrics, baseline: BacktestMetrics, cfg: OddsConfig = DEFAULT_ODDS_CONFIG): CriterionResult[] {
  const target = cfg.rewardFactor * cfg.baseReward;
  const r: CriterionResult[] = [];
  const push = (id: keyof typeof PASS_CRITERIA, pass: boolean, detail: string) =>
    r.push({ id, description: PASS_CRITERIA[id], pass, detail });
  push("beatsBaselineLogLoss", m.logLoss < baseline.logLoss, `${m.logLoss.toFixed(5)} vs ${baseline.logLoss.toFixed(5)}`);
  push("beatsBaselineBrier", m.brier < baseline.brier, `${m.brier.toFixed(5)} vs ${baseline.brier.toFixed(5)}`);
  const citl = PA_CLASSES.map((c) => [c, Math.abs(m.perClass[c].meanPredicted - m.perClass[c].observed)] as const);
  push("calibrationInTheLarge", citl.every(([, d]) => d <= 0.005), citl.map(([c, d]) => `${c} ${d.toFixed(4)}`).join(", "));
  const ece = PA_CLASSES.map((c) => [c, m.perClass[c].ece] as const);
  push("ece", ece.every(([, d]) => d <= 0.01), ece.map(([c, d]) => `${c} ${d.toFixed(4)}`).join(", "));
  const ev = OUTCOMES.map((o) => [o, m.ev[o].actual] as const);
  push("ev", ev.every(([, v]) => Math.abs(v - target) <= 0.5), ev.map(([o, v]) => `${o} ${v.toFixed(2)}`).join(", "));
  return r;
}

/** Constant league-average baseline (prior-season PA rates), the v0 equivalent from play-by-play. */
export function leagueBaseline(prior: PlateAppearance[]): RawProbabilities {
  const counts = PA_CLASSES.map(() => 0);
  for (const pa of prior) counts[classIndex(pa.cls)]!++;
  const n = total(counts);
  const raw = {} as Record<string, number>;
  PA_CLASSES.forEach((c, i) => (raw[c] = counts[i]! / n));
  return raw as RawProbabilities;
}
