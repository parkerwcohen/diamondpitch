import { AVATAR_COLORS, initials } from "@/lib/profile";

/** League "logo": its initials on its color (no uploaded images to moderate). */
export function LeagueBadge({ name, color, size = "md" }: { name: string; color: string; size?: "md" | "lg" }) {
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-2xl font-black ring-1 ring-white/15 ${size === "lg" ? "h-16 w-16 text-xl" : "h-11 w-11 text-sm"}`}
      style={{ background: AVATAR_COLORS[color] ?? AVATAR_COLORS.navy }}>
      {initials(name)}
    </span>
  );
}
