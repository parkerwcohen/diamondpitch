import { OUTCOME_WORDS } from "./notifications";
import { AWARD_LABELS } from "./retention";

export interface Card { kind: "call" | "game" | "streak" | "season" | "achievement"; data: Record<string, any> }
export const CARD_SIZES = { story: [1080, 1920], x: [1200, 675], square: [1080, 1080] } as const;
export type CardSize = keyof typeof CARD_SIZES;

/** The words on a card. Plain facts from the snapshot; no logos, no photos. */
export function cardText(c: Card): { kicker: string; headline: string; lines: string[]; name: string } {
  const d = c.data;
  const name = String(d.name ?? "A fan");
  switch (c.kind) {
    case "call": {
      const half = d.half === "top" ? "Top" : "Bottom";
      return { kicker: `${d.away} @ ${d.home} · ${half} ${d.inning}`, headline: "CALLED IT.",
        lines: [`${OUTCOME_WORDS[d.outcome] ?? d.outcome}${d.batter ? `: ${d.batter}` : ""}`, `+${d.points} points`], name };
    }
    case "game": {
      const acc = d.graded > 0 ? ` (${Math.round((100 * d.correct) / d.graded)}%)` : "";
      const awards = (d.awards ?? []).map((a: string) => AWARD_LABELS[a]?.[1]).filter(Boolean).slice(0, 2).join(" · ");
      return { kicker: `${d.away} ${d.awayScore}, ${d.home} ${d.homeScore}${d.final ? " · Final" : ""}`, headline: `${d.points} POINTS`,
        lines: [`${d.correct} of ${d.graded} at-bats called${acc}`, ...(d.rank ? [`#${d.rank} of ${d.players} fans`] : []), ...(awards ? [awards] : [])], name };
    }
    case "streak":
      return { kicker: "Streak", headline: `${Math.max(d.current, d.longest)} IN A ROW`,
        lines: [d.current >= d.longest ? "And counting." : `Longest streak · current ${d.current}`], name };
    case "achievement":
      return { kicker: "Achievement unlocked", headline: String(d.achievement).toUpperCase(), lines: [String(d.description)], name };
    case "season":
      return { kicker: `${d.season} season`, headline: `#${d.rank}`, lines: [`of ${d.of} fans · ${d.points} points`], name };
  }
}
