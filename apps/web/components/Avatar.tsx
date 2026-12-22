import { AVATAR_COLORS, initials } from "@/lib/profile";

export function Avatar({ name, color, size = "md" }: { name: string; color?: string | null; size?: "sm" | "md" | "lg" }) {
  const dims = size === "lg" ? "h-14 w-14 text-lg" : size === "sm" ? "h-8 w-8 text-[11px]" : "h-10 w-10 text-sm";
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-full font-black ring-1 ring-white/15 ${dims}`}
      style={{ background: AVATAR_COLORS[color ?? "navy"] ?? AVATAR_COLORS.navy }}>
      {initials(name)}
    </span>
  );
}
