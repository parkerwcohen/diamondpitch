"use client";
import { useCallback, useEffect, useState } from "react";
import type { Challenge } from "@/lib/retention";
import { call } from "@/lib/social";
import { supabase } from "@/lib/supabase";

/** Today's three challenges with progress; refreshes when a pick settles. */
export function ChallengesCard() {
  const [data, setData] = useState<{ challenges: Challenge[]; perfectDays: number } | null>(null);
  const load = useCallback(() => call<{ challenges: Challenge[]; perfectDays: number }>("get_my_challenges").then((r) => r.ok && setData(r)), []);
  useEffect(() => {
    load();
    const sb = supabase();
    const ch = sb.channel(`chal-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "at_bats" }, (p) => {
        const s = (p.new as { state?: string }).state;
        if (s === "SETTLED" || s === "VOIDED") setTimeout(load, 1500);
      }).subscribe();
    return () => { sb.removeChannel(ch); };
  }, [load]);
  if (!data?.challenges?.length) return null;
  const done = data.challenges.filter((c) => c.done).length;
  return (
    <section aria-label="Today's challenges" className="rounded-2xl border border-line bg-navy-900 p-4" data-testid="challenges">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="font-bold">Today&apos;s challenges</h2>
        <span className="text-xs text-muted">{done}/3 done{data.perfectDays > 1 ? ` · ${data.perfectDays}-day run` : ""}</span>
      </div>
      <ul className="space-y-2">
        {data.challenges.map((c) => (
          <li key={c.code} data-code={c.code} data-done={c.done ? "" : undefined}>
            <div className="flex justify-between text-sm">
              <span className={c.done ? "text-green-300" : ""}>{c.done ? "✓ " : ""}{c.title}</span>
              <span className="tabular text-muted">{c.progress}/{c.target}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label={c.title} aria-valuemin={0} aria-valuemax={c.target} aria-valuenow={c.progress}>
              <div className={`h-full rounded-full ${c.done ? "bg-win" : "bg-accent"}`} style={{ width: `${(100 * c.progress) / c.target}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
