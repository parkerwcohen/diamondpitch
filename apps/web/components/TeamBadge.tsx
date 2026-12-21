import { teamColor, textOn } from "@/lib/teams";
import type { TeamLite } from "@/lib/types";

export function TeamBadge({ team, size = "md" }: { team: TeamLite; size?: "sm" | "md" | "lg" }) {
  const bg = teamColor(team.provider_id);
  const dims = size === "lg" ? "h-14 w-14 text-base" : size === "sm" ? "h-8 w-8 text-[10px]" : "h-10 w-10 text-xs";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-black tracking-tight ring-1 ring-white/15 ${dims}`}
      style={{ background: bg, color: textOn(bg) }}
      aria-label={team.name}
    >
      {team.abbreviation}
    </span>
  );
}
