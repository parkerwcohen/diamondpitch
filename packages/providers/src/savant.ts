import { classifyEvent, EVENT_CODE_RULES, type Hand, type PlateAppearance } from "@dp/baseball";

/**
 * Baseball Savant (Statcast search) CSV export. One row per pitch; the PA-ending
 * pitch carries a non-empty `events` column. Public data, MLB terms apply:
 * personal / non-commercial use only. Never commit downloads (data/cache is git-ignored).
 */
export const SAVANT_ROW_CAP = 25_000;

/**
 * PA-ending event codes to request (server-side filter: only the last pitch of each PA,
 * ~4x fewer rows). Every terminal code we know; the downloader checks season totals
 * against MLB's official PA count so a missing code cannot go unnoticed.
 */
export const SAVANT_PA_EVENTS: readonly string[] = Object.keys(EVENT_CODE_RULES).filter(
  (c) => !c.startsWith("os_ruling") && c !== "strike_out",
);

export function savantCsvUrl(from: string, to: string, season: number): string {
  const q = new URLSearchParams({
    all: "true",
    hfGT: "R|",
    hfAB: SAVANT_PA_EVENTS.map((c) => `${c}|`).join(""),
    hfSea: `${season}|`,
    player_type: "batter",
    game_date_gt: from,
    game_date_lt: to,
    type: "details",
  });
  return `https://baseballsavant.mlb.com/statcast_search/csv?${q}`;
}

/** RFC-4180 CSV parser (quotes, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const num = (s: string | undefined): number | null => {
  if (s === undefined || s === "" || s === "null" || s === "NA") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const hand = (s: string | undefined): Hand | null => (s === "L" || s === "R" ? s : null);

export interface SavantParseResult {
  pitchRows: number;
  pas: PlateAppearance[];
  skipped: number;
}

/** Keep only PA-ending rows and normalize them. */
export function savantCsvToPlateAppearances(text: string): SavantParseResult {
  const rows = parseCsv(text);
  if (rows.length === 0) return { pitchRows: 0, pas: [], skipped: 0 };
  const header = rows[0]!.map((h) => h.trim());
  const ix = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`savant csv missing column ${name}`);
    return i;
  };
  const c = {
    date: ix("game_date"), pk: ix("game_pk"), ab: ix("at_bat_number"), year: ix("game_year"),
    batter: ix("batter"), pitcher: ix("pitcher"), stand: ix("stand"), pThrows: ix("p_throws"),
    home: ix("home_team"), away: ix("away_team"), inning: ix("inning"), half: ix("inning_topbot"), outs: ix("outs_when_up"),
    on1: ix("on_1b"), on2: ix("on_2b"), on3: ix("on_3b"), events: ix("events"),
    tto: ix("n_thruorder_pitcher"), ls: ix("launch_speed"), la: ix("launch_angle"),
    xba: ix("estimated_ba_using_speedangle"), xslg: ix("estimated_slg_using_speedangle"),
    lsa: ix("launch_speed_angle"),
  };
  const pas: PlateAppearance[] = [];
  let skipped = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const g = (i: number): string => row[i] ?? "";
    const code = g(c.events).trim();
    if (!code) continue;
    const stand = hand(g(c.stand));
    const pThrows = hand(g(c.pThrows));
    const pk = num(g(c.pk));
    const ab = num(g(c.ab));
    const batter = num(g(c.batter));
    const pitcher = num(g(c.pitcher));
    if (!stand || !pThrows || pk === null || ab === null || batter === null || pitcher === null) {
      skipped++;
      continue;
    }
    const occupied = (s: string | undefined) => num(s) !== null;
    const inPlay = num(g(c.ls)) !== null;
    pas.push({
      gameDate: g(c.date),
      gamePk: pk,
      atBatNumber: ab,
      season: num(g(c.year)) ?? Number(g(c.date).slice(0, 4)),
      batterId: batter,
      pitcherId: pitcher,
      stand,
      pThrows,
      homeTeam: g(c.home),
      awayTeam: g(c.away),
      inning: num(g(c.inning)) ?? 0,
      topBottom: g(c.half) === "Bot" ? "Bot" : "Top",
      outs: num(g(c.outs)) ?? 0,
      bases: (occupied(g(c.on1)) ? 1 : 0) | (occupied(g(c.on2)) ? 2 : 0) | (occupied(g(c.on3)) ? 4 : 0),
      eventCode: code,
      cls: classifyEvent(code),
      timesThroughOrder: num(g(c.tto)),
      launchSpeed: inPlay ? num(g(c.ls)) : null,
      launchAngle: inPlay ? num(g(c.la)) : null,
      xba: num(g(c.xba)),
      xslg: num(g(c.xslg)),
      barrel: num(g(c.lsa)) === 6,
    });
  }
  return { pitchRows: rows.length - 1, pas, skipped };
}

/** Chronological, deterministic order: date, game, at-bat. */
export function sortPlateAppearances(pas: PlateAppearance[]): PlateAppearance[] {
  return pas.sort((a, b) =>
    a.gameDate < b.gameDate ? -1 : a.gameDate > b.gameDate ? 1 : a.gamePk - b.gamePk || a.atBatNumber - b.atBatNumber,
  );
}
