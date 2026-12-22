"use client";
import { useEffect, useState } from "react";
import type { Achievement } from "@/lib/retention";
import { call } from "@/lib/social";
import { ShareButton } from "./ShareButton";

export function AchievementsView() {
  const [list, setList] = useState<Achievement[] | null>(null);
  useEffect(() => { call<{ achievements: Achievement[] }>("get_achievements", { p_username: null }).then((r) => setList(r.ok ? r.achievements : [])); }, []);
  if (!list) return <p className="text-muted">Loading…</p>;
  const earned = list.filter((a) => a.earnedAt).length;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Achievements</h1>
        <p className="text-sm text-muted" data-testid="ach-count">{earned} of {list.length} earned</p>
      </div>
      <ul className="grid grid-cols-2 gap-2" data-testid="achievements">
        {list.map((a) => (
          <li key={a.code} className={`flex flex-col rounded-2xl border p-3 ${a.earnedAt ? "border-line bg-navy-900" : "border-line/50 bg-navy-950 opacity-60"}`}
            data-earned={a.earnedAt ? "" : undefined} data-code={a.code}>
            <span aria-hidden className={`text-3xl ${a.earnedAt ? "" : "grayscale"}`}>{a.earnedAt ? a.icon : "🔒"}</span>
            <span className="mt-1 font-bold">{a.name}</span>
            <span className="text-xs text-muted">{a.description}</span>
            {a.earnedAt && (
              <span className="mt-auto flex items-center justify-between gap-1 pt-2">
                <span className="text-[11px] text-muted">{new Date(a.earnedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                <ShareButton kind="achievement" refId={a.code} label="Share" className="min-h-9 px-2 text-xs" />
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className="text-center text-[11px] text-muted">Badges are bragging rights only. They don&apos;t add points.</p>
    </div>
  );
}
