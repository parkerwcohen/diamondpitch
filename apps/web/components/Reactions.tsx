"use client";
import { useState } from "react";
import { call } from "@/lib/social";

export const EMOJI = ["🔥", "👏", "😂", "😮", "⚾", "😭"] as const;
export interface ReactionSummary { counts: Record<string, number>; mine: string[] }

/** Existing reactions as tappable pills; `picker` adds the full row. */
export function Reactions({ target, id, initial, picker = false }: { target: "activity" | "message"; id: string; initial: ReactionSummary; picker?: boolean }) {
  const [r, setR] = useState(initial);
  async function toggle(e: string) {
    const mine = r.mine.includes(e);
    setR({ counts: { ...r.counts, [e]: Math.max(0, (r.counts[e] ?? 0) + (mine ? -1 : 1)) }, mine: mine ? r.mine.filter((x) => x !== e) : [...r.mine, e] });
    const res = await call<{ reactions: ReactionSummary }>("toggle_reaction", { p_target_type: target, p_target_id: id, p_emoji: e });
    if (res.ok) setR(res.reactions);
  }
  const shown = picker ? EMOJI : EMOJI.filter((e) => (r.counts[e] ?? 0) > 0);
  if (!shown.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1" data-testid="reactions">
      {shown.map((e) => (
        <button key={e} type="button" onClick={() => toggle(e)} aria-pressed={r.mine.includes(e)} aria-label={`React ${e}`}
          className={`inline-flex min-h-9 min-w-11 items-center justify-center gap-1 rounded-full border px-2 text-sm ${r.mine.includes(e) ? "border-white/60 bg-white/15" : "border-line"}`}>
          {e}{(r.counts[e] ?? 0) > 0 && <span className="text-xs tabular-nums">{r.counts[e]}</span>}
        </button>
      ))}
    </div>
  );
}
