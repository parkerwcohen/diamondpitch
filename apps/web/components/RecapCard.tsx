"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { OUTCOME_WORDS } from "@/lib/notifications";
import { AWARD_LABELS } from "@/lib/retention";
import { call } from "@/lib/social";
import { ShareButton } from "./ShareButton";

interface Pick { outcome: string; points?: number; pointsIfCorrect?: number; actual?: string | null; batter: string | null; inning: number; half: string }
interface Recap {
  points: number; correct: number; missed: number; voids: number; accuracy: number | null; longestStreak: number; rank: number; players: number;
  best: Pick | null; worst: Pick | null; awards: string[]; friends: Array<{ displayName: string; username: string | null; points: number }>;
}
const inn = (p: Pick) => `${p.half === "top" ? "▲" : "▼"}${p.inning}`;

/** Shown on a finished game: your recap, built by the server when the game ended. */
export function RecapCard({ gameId }: { gameId: string }) {
  const [r, setR] = useState<Recap | null>(null);
  useEffect(() => {
    let tries = 0;
    const load = () => call<{ recap: Recap }>("get_game_recap", { p_game: gameId }).then((x) => {
      if (x.ok) setR(x.recap); else if (++tries < 5) setTimeout(load, 2000); // the recap lands a moment after "Final"
    });
    load();
  }, [gameId]);
  if (!r) return null;
  return (
    <section aria-label="Your game recap" className="anim-slide-up space-y-3 rounded-2xl border border-line bg-navy-900 p-4" data-testid="recap">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] uppercase tracking-widest text-muted">Your recap</div>
          <div className="text-3xl font-black tabular" data-testid="recap-points">{r.points} <span className="text-base font-bold text-muted">pts</span></div>
          <div className="text-sm text-muted">#{r.rank} of {r.players} {r.players === 1 ? "fan" : "fans"} in this game</div>
        </div>
        <ShareButton kind="game" refId={gameId} label="Share recap" />
      </div>
      {r.awards.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-testid="awards">
          {r.awards.map((a) => <li key={a} className="rounded-full bg-amber-400/15 px-2.5 py-1 text-xs font-bold text-amber-200">{AWARD_LABELS[a]?.[0]} {AWARD_LABELS[a]?.[1] ?? a}</li>)}
        </ul>
      )}
      <dl className="grid grid-cols-4 gap-2 text-center text-xs">
        {([["Correct", r.correct], ["Missed", r.missed], ["Void", r.voids], ["Accuracy", r.accuracy === null ? "—" : `${r.accuracy}%`]] as const).map(([k, v]) => (
          <div key={k} className="rounded-lg bg-navy-950 p-2"><dt className="text-muted">{k}</dt><dd className="text-lg font-extrabold tabular">{v}</dd></div>
        ))}
      </dl>
      <div className="space-y-1 text-sm">
        {r.best && <p data-testid="recap-best"><span className="text-muted">Best call:</span> {OUTCOME_WORDS[r.best.outcome]} on {r.best.batter ?? "the batter"} ({inn(r.best)}), +{r.best.points}</p>}
        {r.worst && <p><span className="text-muted">Toughest miss:</span> {OUTCOME_WORDS[r.worst.outcome]} on {r.worst.batter ?? "the batter"} ({inn(r.worst)}){r.worst.actual ? `, it was a ${OUTCOME_WORDS[r.worst.actual]?.toLowerCase()}` : ""}</p>}
        {r.longestStreak >= 2 && <p><span className="text-muted">Longest streak:</span> {r.longestStreak} in a row</p>}
      </div>
      {r.friends.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-muted">Friends in this game</div>
          <ul className="divide-y divide-line/60 text-sm">
            {r.friends.map((f) => (
              <li key={`${f.username}-${f.displayName}`} className="flex justify-between py-1.5">
                {f.username ? <Link href={`/u/${f.username}`}>{f.displayName}</Link> : <span>{f.displayName}</span>}
                <span className={`tabular font-bold ${f.points > r.points ? "text-red-200" : f.points < r.points ? "text-green-300" : ""}`}>{f.points}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
