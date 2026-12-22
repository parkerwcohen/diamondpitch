import { describe, expect, it } from "vitest";
import { PA_CLASSES, type PaClass, type PlateAppearance } from "@dp/baseball";
import {
  buildFeatureSet,
  buildV1Features,
  checkCriteria,
  CountsStore,
  evaluate,
  keysForQuery,
  leagueBaseline,
  queryForPa,
  v1Probabilities,
  V1_DEFAULT_PARAMS,
  zeroCounts,
  calibrationBins,
  type V1Features,
  type V1Params,
} from "../src/index";

const LEAGUE = [0.22, 0.085, 0.45, 0.19, 0.032, 0.023];
const league = { matchup: LEAGUE, batterSide: LEAGUE, pitcherHand: LEAGUE, all: LEAGUE };
const empty = () => ({ split: { cur: zeroCounts(), prev: zeroCounts() }, all: { cur: zeroCounts(), prev: zeroCounts() } });
const base = (): V1Features => ({ stand: "R", pThrows: "R", batter: empty(), pitcher: empty(), league, park: null, state: null });
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
const K = 0;
const HR = 4;

/** A player with `n` PAs at the given rates. */
function counts(n: number, rates: number[]): number[] {
  return rates.map((r) => Math.round(r * n));
}

describe("model v1", () => {
  it("an unknown batter vs an unknown pitcher gets the league matchup rates", () => {
    const { raw } = v1Probabilities(base());
    PA_CLASSES.forEach((c, i) => expect(raw[c]).toBeCloseTo(LEAGUE[i]! / LEAGUE.reduce((a, b) => a + b), 6));
  });

  it("always returns six positive probabilities summing to 1", () => {
    const f = base();
    f.batter.all.cur = [300, 0, 0, 0, 0, 0]; // pathological: every PA a strikeout
    f.batter.split.cur = [300, 0, 0, 0, 0, 0];
    const { raw } = v1Probabilities(f);
    expect(sum(raw)).toBeCloseTo(1, 9);
    for (const c of PA_CLASSES) expect(raw[c]).toBeGreaterThan(0);
  });

  it("never returns NaN when a league platoon cell is empty", () => {
    const f = base();
    const zeroVoid = [0.22, 0.085, 0.45, 0.19, 0.032, 0];
    f.league = { ...league, matchup: zeroVoid, pitcherHand: zeroVoid };
    const { raw } = v1Probabilities(f);
    for (const c of PA_CLASSES) expect(Number.isFinite(raw[c])).toBe(true);
    expect(sum(raw)).toBeCloseTo(1, 9);
  });

  it("a high-strikeout batter raises K, and more evidence moves it further (shrinkage)", () => {
    const kRates = [0.35, 0.08, 0.38, 0.15, 0.02, 0.02];
    const at = (n: number) => {
      const f = base();
      f.batter.all.cur = counts(n, kRates);
      f.batter.split.cur = counts(n / 2, kRates);
      return v1Probabilities(f).raw.STRIKEOUT;
    };
    const lg = v1Probabilities(base()).raw.STRIKEOUT;
    expect(at(50)).toBeGreaterThan(lg);
    expect(at(600)).toBeGreaterThan(at(50));
    expect(at(600)).toBeLessThan(0.35); // never fully trusts the sample
  });

  it("batter and pitcher effects combine (odds ratio)", () => {
    const strong = [0.32, 0.08, 0.4, 0.16, 0.02, 0.02];
    const f = base();
    f.batter.all.cur = counts(600, strong);
    f.batter.split.cur = counts(300, strong);
    const onlyBatter = v1Probabilities(f).raw.STRIKEOUT;
    f.pitcher.all.cur = counts(800, strong);
    f.pitcher.split.cur = counts(400, strong);
    expect(v1Probabilities(f).raw.STRIKEOUT).toBeGreaterThan(onlyBatter);
  });

  it("prior-season PAs count only with weight wPrev", () => {
    const f = base();
    f.batter.all.prev = counts(600, [0.35, 0.08, 0.38, 0.15, 0.02, 0.02]);
    const none: V1Params = { ...V1_DEFAULT_PARAMS, wPrev: 0 };
    expect(v1Probabilities(f, none).raw.STRIKEOUT).toBeCloseTo(v1Probabilities(base(), none).raw.STRIKEOUT, 9);
    expect(v1Probabilities(f).raw.STRIKEOUT).toBeGreaterThan(v1Probabilities(base()).raw.STRIKEOUT);
  });

  it("a home-run park raises HR, regressed by kPark", () => {
    const f = base();
    const road = counts(6000, LEAGUE);
    const home = road.slice();
    home[HR] = Math.round(home[HR]! * 1.3);
    f.park = { home, road };
    const p = v1Probabilities(f);
    expect(p.raw.HOME_RUN).toBeGreaterThan(v1Probabilities(base()).raw.HOME_RUN);
    expect(p.parkFactor![HR]).toBeGreaterThan(1);
    expect(p.parkFactor![HR]).toBeLessThan(1.3);
    expect(p.parkFactor![K]).toBeCloseTo(1, 1);
  });
});

describe("model v1.1 adjustments", () => {
  const adj = { tempHr: 0.02, windHr: 0.02, tempHit: 0.003, barrelHr: 1, xbaHit: 1, kContact: 100 };
  const p11: V1Params = { ...V1_DEFAULT_PARAMS, name: "v1.1", adj };

  it("are exactly v1 when turned off or when there is nothing to adjust", () => {
    const f = base();
    expect(v1Probabilities(f, p11).raw).toEqual(v1Probabilities(f).raw);
    f.weather = { tempF: 95, windMph: 15, windOut: 1, indoor: false };
    expect(v1Probabilities(f, { ...p11, adj: undefined }).raw).toEqual(v1Probabilities(base()).raw);
  });

  it("hot weather with wind blowing out raises HR; domes ignore weather", () => {
    const hot = base();
    hot.weather = { tempF: 95, windMph: 15, windOut: 1, indoor: false };
    const cold = base();
    cold.weather = { tempF: 45, windMph: 15, windOut: -1, indoor: false };
    const dome = base();
    dome.weather = { tempF: 95, windMph: 15, windOut: 1, indoor: true };
    const hr = (f: V1Features) => v1Probabilities(f, p11).raw.HOME_RUN;
    expect(hr(hot)).toBeGreaterThan(hr(base()));
    expect(hr(cold)).toBeLessThan(hr(base()));
    expect(hr(dome)).toBeCloseTo(hr(base()), 12);
  });

  it("a batter who barrels the ball more gets a higher HR chance, shrunk by kContact", () => {
    const league = [100000, 8000, 100000, 32000, 40000]; // 8% barrels, .320 xBA on contact
    const make = (bbe: number) => {
      const f = base();
      f.contact = { batter: { cur: [bbe, bbe * 0.16, bbe, bbe * 0.32, bbe * 0.5], prev: [0, 0, 0, 0, 0] }, pitcher: { cur: [0, 0, 0, 0, 0], prev: [0, 0, 0, 0, 0] }, league };
      return v1Probabilities(f, p11).raw.HOME_RUN;
    };
    expect(make(50)).toBeGreaterThan(v1Probabilities(base(), p11).raw.HOME_RUN);
    expect(make(400)).toBeGreaterThan(make(50));
  });
});

let seq = 0;
function pa(o: Partial<PlateAppearance> & { cls: PaClass; gameDate: string }): PlateAppearance {
  return {
    gamePk: 1, atBatNumber: ++seq, season: Number(o.gameDate.slice(0, 4)), batterId: 10, pitcherId: 20,
    stand: "R", pThrows: "R", homeTeam: "ATL", awayTeam: "NYM", inning: 1, topBottom: "Top", outs: 0, bases: 0,
    eventCode: "x", timesThroughOrder: 1, launchSpeed: null, launchAngle: null, xba: null, xslg: null, barrel: false,
    ...o,
  };
}

describe("v1 features", () => {
  const prior = PA_CLASSES.flatMap((c, i) => Array.from({ length: 1000 * (i + 1) }, (_, j) =>
    pa({ cls: c, gameDate: "2024-06-01", batterId: 1000 + (j % 50), pitcherId: 2000 + (j % 40), stand: j % 3 ? "R" : "L" })));

  it("no leakage: a PA never sees its own game date", () => {
    const season = [
      pa({ cls: "HOME_RUN", gameDate: "2025-04-01" }),
      pa({ cls: "HOME_RUN", gameDate: "2025-04-01" }),
      pa({ cls: "STRIKEOUT", gameDate: "2025-04-02" }),
    ];
    const f = buildFeatureSet(prior, season);
    expect(f[0]!.batter.all.cur).toEqual(zeroCounts());
    expect(f[1]!.batter.all.cur).toEqual(zeroCounts()); // same date: still unseen
    expect(f[2]!.batter.all.cur).toEqual([0, 0, 0, 0, 2, 0]);
    expect(f[2]!.batter.split.cur).toEqual([0, 0, 0, 0, 2, 0]);
  });

  it("snapshots are frozen copies, not live counters", () => {
    const season = [pa({ cls: "WALK", gameDate: "2025-04-01" }), pa({ cls: "WALK", gameDate: "2025-04-02" }), pa({ cls: "WALK", gameDate: "2025-04-03" })];
    const f = buildFeatureSet(prior, season);
    expect(f[1]!.batter.all.cur).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it("uses the prior season as league reference", () => {
    const store = new CountsStore();
    store.addAll(prior);
    const f = buildV1Features(store.get, queryForPa(pa({ cls: "HIT", gameDate: "2025-04-01" })));
    const n = prior.length;
    expect(f.league.all[5]).toBeCloseTo(6000 / n, 9);
  });

  it("keysForQuery lists every key the feature builder reads (what the live worker fetches)", () => {
    const store = new CountsStore();
    store.addAll(prior);
    const q = queryForPa(pa({ cls: "HIT", gameDate: "2025-04-01", outs: 2, bases: 3 }));
    const read = new Set<string>();
    buildV1Features((k) => (read.add(k), store.get(k)), q);
    const allowed = new Set(keysForQuery(q));
    for (const k of read) expect(allowed.has(k), k).toBe(true);
  });

  it("rejects unsorted input", () => {
    expect(() => buildFeatureSet(prior, [pa({ cls: "HIT", gameDate: "2025-04-02" }), pa({ cls: "HIT", gameDate: "2025-04-01" })])).toThrow();
  });
});

describe("backtest metrics", () => {
  // 10,000 PAs drawn exactly at the league rates
  const pas: PlateAppearance[] = PA_CLASSES.flatMap((c, i) =>
    Array.from({ length: Math.round(LEAGUE[i]! * 10000) }, () => pa({ cls: c, gameDate: "2025-05-01" })));
  const truth = leagueBaseline(pas);
  const preds = pas.map(() => truth);

  it("a calibrated constant model: perfect calibration in the large, EV ≈ 9 before rounding", () => {
    const m = evaluate("truth", pas, preds);
    for (const c of PA_CLASSES) expect(Math.abs(m.perClass[c].meanPredicted - m.perClass[c].observed)).toBeLessThan(1e-12);
    for (const o of ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN"] as const) {
      expect(m.ev[o].actual).toBeCloseTo(m.ev[o].expected, 6);
      expect(Math.abs(m.ev[o].actual - 9)).toBeLessThan(0.5); // rounding to whole points only
    }
    const entropy = -PA_CLASSES.reduce((a, c) => a + truth[c] * Math.log(truth[c]), 0);
    expect(m.logLoss).toBeCloseTo(entropy, 9);
  });

  it("a miscalibrated model fails the criteria and loses to the baseline", () => {
    const bad = { ...truth, HOME_RUN: truth.HOME_RUN * 2, IN_PLAY_OUT: truth.IN_PLAY_OUT - truth.HOME_RUN };
    const m = evaluate("bad", pas, pas.map(() => bad));
    const base = evaluate("base", pas, preds);
    const r = checkCriteria(m, base);
    expect(r.find((x) => x.id === "beatsBaselineLogLoss")!.pass).toBe(false);
    expect(r.find((x) => x.id === "calibrationInTheLarge")!.pass).toBe(false);
    expect(r.find((x) => x.id === "ev")!.pass).toBe(false);
  });

  it("calibration bins are equal-count and ordered", () => {
    const pred = Array.from({ length: 1000 }, (_, i) => i / 1000);
    const y = pred.map((p) => (p > 0.5 ? 1 : 0));
    const bins = calibrationBins(pred, y);
    expect(bins).toHaveLength(10);
    expect(bins.every((b) => b.n === 100)).toBe(true);
    expect(bins[0]!.observed).toBe(0);
    expect(bins[9]!.observed).toBe(1);
  });
});
