import type { Hand, PlateAppearance } from "@dp/baseball";
import { classIndex, ratesOf, total, zeroCounts, zeroQuality, type Counts, type Quality, type V1Features } from "./model-v1";

/**
 * Counts the model needs, addressed by string keys so that the in-memory backtest
 * store and the database-backed live worker answer exactly the same questions.
 *
 *   b|<season>|<batterId>|<pitcherHand or *>     batter outcomes
 *   p|<season>|<pitcherId>|<batterSide or *>     pitcher outcomes allowed
 *   L|<season>|<batterSide><pitcherHand>         league, by platoon matchup
 *   ph|<season>|<team> / pr|<season>|<team>      all PAs in that team's home / road games
 *   st|<season>|<outs>|<bases>                   league, by base/out state
 *   qb|<season>|<batterId>, qp|<season>|<pitcherId>, qL|<season>
 *                                                contact quality (v1.1): [battedBalls, barrels, xbaN, sumXba, hardHit]
 */
export type CountsLookup = (key: string) => Counts | undefined;

export interface V1Query {
  season: number;
  batterId: number;
  pitcherId: number;
  stand: Hand;
  pThrows: Hand;
  homeTeam: string | null;
  outs: number | null;
  bases: number | null;
  /** v1.1 only; game-time weather */
  weather?: V1Features["weather"];
}

export function keysForPa(pa: PlateAppearance): string[] {
  const s = pa.season;
  return [
    `b|${s}|${pa.batterId}|${pa.pThrows}`,
    `b|${s}|${pa.batterId}|*`,
    `p|${s}|${pa.pitcherId}|${pa.stand}`,
    `p|${s}|${pa.pitcherId}|*`,
    `L|${s}|${pa.stand}${pa.pThrows}`,
    `ph|${s}|${pa.homeTeam}`,
    `pr|${s}|${pa.awayTeam}`,
    `st|${s}|${pa.outs}|${pa.bases}`,
  ];
}

const HANDS: Hand[] = ["L", "R"];

/** Every key buildV1Features may read for a query (the worker fetches exactly these). */
export function keysForQuery(q: V1Query): string[] {
  const keys: string[] = [];
  for (const s of [q.season, q.season - 1]) {
    keys.push(`b|${s}|${q.batterId}|${q.pThrows}`, `b|${s}|${q.batterId}|*`);
    keys.push(`p|${s}|${q.pitcherId}|${q.stand}`, `p|${s}|${q.pitcherId}|*`);
    for (const a of HANDS) for (const b of HANDS) keys.push(`L|${s}|${a}${b}`);
  }
  const prev = q.season - 1;
  if (q.homeTeam) keys.push(`ph|${prev}|${q.homeTeam}`, `pr|${prev}|${q.homeTeam}`);
  if (q.outs !== null && q.bases !== null) keys.push(`st|${prev}|${q.outs}|${q.bases}`);
  for (const s of [q.season, q.season - 1]) keys.push(`qb|${s}|${q.batterId}`, `qp|${s}|${q.pitcherId}`, `qL|${s}`);
  return keys;
}

const add = (a: Counts, b: Counts | undefined) => (b ? a.map((v, i) => v + b[i]!) : a);

/** Minimum league sample before a season can serve as the league reference. */
const MIN_LEAGUE_PA = 20_000;

/**
 * League reference: the prior season when we have it (stable, no leakage);
 * otherwise the current season to date.
 */
function leagueSeason(get: CountsLookup, season: number): number {
  let n = 0;
  for (const a of HANDS) for (const b of HANDS) n += total(get(`L|${season - 1}|${a}${b}`) ?? zeroCounts());
  return n >= MIN_LEAGUE_PA ? season - 1 : season;
}

export function buildV1Features(get: CountsLookup, q: V1Query): V1Features {
  const c = (k: string) => get(k) ?? zeroCounts();
  const ls = leagueSeason(get, q.season);
  const L = (s: Hand | "*", t: Hand | "*") => {
    let acc = zeroCounts();
    for (const a of HANDS) for (const b of HANDS) {
      if ((s === "*" || s === a) && (t === "*" || t === b)) acc = add(acc, get(`L|${ls}|${a}${b}`));
    }
    return acc;
  };
  const leagueAll = L("*", "*");
  if (total(leagueAll) === 0) throw new Error(`no league data for season ${q.season}`);
  const prev = q.season - 1;
  const parkHome = q.homeTeam ? get(`ph|${prev}|${q.homeTeam}`) : undefined;
  const parkRoad = q.homeTeam ? get(`pr|${prev}|${q.homeTeam}`) : undefined;
  const state = q.outs !== null && q.bases !== null ? get(`st|${prev}|${q.outs}|${q.bases}`) : undefined;
  return {
    stand: q.stand,
    pThrows: q.pThrows,
    batter: {
      split: { cur: c(`b|${q.season}|${q.batterId}|${q.pThrows}`), prev: c(`b|${prev}|${q.batterId}|${q.pThrows}`) },
      all: { cur: c(`b|${q.season}|${q.batterId}|*`), prev: c(`b|${prev}|${q.batterId}|*`) },
    },
    pitcher: {
      split: { cur: c(`p|${q.season}|${q.pitcherId}|${q.stand}`), prev: c(`p|${prev}|${q.pitcherId}|${q.stand}`) },
      all: { cur: c(`p|${q.season}|${q.pitcherId}|*`), prev: c(`p|${prev}|${q.pitcherId}|*`) },
    },
    league: {
      matchup: ratesOf(L(q.stand, q.pThrows)),
      batterSide: ratesOf(L(q.stand, "*")),
      pitcherHand: ratesOf(L("*", q.pThrows)),
      all: ratesOf(leagueAll),
    },
    weather: q.weather ?? null,
    contact: {
      batter: { cur: get(`qb|${q.season}|${q.batterId}`) ?? zeroQuality(), prev: get(`qb|${prev}|${q.batterId}`) ?? zeroQuality() },
      pitcher: { cur: get(`qp|${q.season}|${q.pitcherId}`) ?? zeroQuality(), prev: get(`qp|${prev}|${q.pitcherId}`) ?? zeroQuality() },
      league: get(`qL|${ls}`) ?? zeroQuality(),
    },
    park: parkHome && parkRoad && total(parkHome) > 0 && total(parkRoad) > 0 ? { home: parkHome, road: parkRoad } : null,
    state: state && total(state) > 0 ? state : null,
  };
}

/** In-memory counts store used by the backtest (and tests). */
export class CountsStore {
  private m = new Map<string, Counts>();
  readonly get: CountsLookup = (k) => this.m.get(k);
  add(pa: PlateAppearance): void {
    const i = classIndex(pa.cls);
    for (const k of keysForPa(pa)) {
      let c = this.m.get(k);
      if (!c) this.m.set(k, (c = zeroCounts()));
      c[i]!++;
    }
    const q = qualityOf(pa);
    if (q) {
      for (const k of [`qb|${pa.season}|${pa.batterId}`, `qp|${pa.season}|${pa.pitcherId}`, `qL|${pa.season}`]) {
        let a = this.m.get(k);
        if (!a) this.m.set(k, (a = zeroQuality()));
        for (let j = 0; j < 5; j++) a[j]! += q[j]!;
      }
    }
  }
  addAll(pas: Iterable<PlateAppearance>): void {
    for (const pa of pas) this.add(pa);
  }
}

/** One PA's contribution to contact quality, or null when it was not a tracked batted ball. */
export function qualityOf(pa: PlateAppearance): Quality | null {
  if (pa.launchSpeed === null) return null;
  return [1, pa.barrel ? 1 : 0, pa.xba === null ? 0 : 1, pa.xba ?? 0, pa.launchSpeed >= 95 ? 1 : 0];
}

export function queryForPa(pa: PlateAppearance): V1Query {
  return {
    season: pa.season,
    batterId: pa.batterId,
    pitcherId: pa.pitcherId,
    stand: pa.stand,
    pThrows: pa.pThrows,
    homeTeam: pa.homeTeam,
    outs: pa.outs,
    bases: pa.bases,
  };
}
