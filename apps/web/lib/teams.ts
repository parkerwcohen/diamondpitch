// Team colors only (no logos: we don't have a license). Keyed by MLB team id.
const COLORS: Record<string, string> = {
  "108": "#BA0021", "109": "#A71930", "110": "#DF4601", "111": "#BD3039", "112": "#0E3386", "113": "#C6011F",
  "114": "#00385D", "115": "#33006F", "116": "#0C2340", "117": "#EB6E1F", "118": "#004687", "119": "#005A9C",
  "120": "#AB0003", "121": "#FF5910", "133": "#003831", "134": "#FDB827", "135": "#2F241D", "136": "#005C5C",
  "137": "#FD5A1E", "138": "#C41E3A", "139": "#092C5C", "140": "#003278", "141": "#134A8E", "142": "#002B5C",
  "143": "#E81828", "144": "#CE1141", "145": "#27251F", "146": "#00A3E0", "147": "#0C2340", "158": "#12284B",
};

export function teamColor(providerId: string | null | undefined): string {
  return (providerId && COLORS[providerId]) || "#334155";
}

/** Black or white text, whichever reads better on the team color (WCAG luminance). */
export function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.35 ? "#0b1020" : "#ffffff";
}
