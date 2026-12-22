"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { OUTCOME_WORDS } from "@/lib/notifications";
import { call } from "@/lib/social";
import { PointsChart, type DayPoint } from "./PointsChart";

interface A {
  summary: { picks: number; graded: number; correct: number; voids: number; points: number; accuracy: number | null; games: number; avgPerGame: number | null; longestStreak: number;
    bestGame: { gameId: string; date: string; away: string; home: string; points: number } | null; bestWeek: { start: string; points: number } | null; bestMonth: { start: string; points: number } | null };
  byOutcome: Array<{ outcome: string; picks: number; correct: number; accuracy: number | null }>;
  series: DayPoint[]; teams: string[];
}
interface F { outcome: string; team: string; batter: string; pitcher: string; from: string; to: string }
const empty: F = { outcome: "", team: "", batter: "", pitcher: "", from: "", to: "" };
const field = "min-h-11 rounded-lg border border-line bg-navy-950 px-2 text-sm";
const d = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function AnalyticsView() {
  const [f, setF] = useState<F>(empty);
  const [a, setA] = useState<A | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    const t = setTimeout(async () => {
      const req = ++latest.current;
      const filters = Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim()));
      const r = await call<A>("my_analytics", { p_filters: filters });
      if (req === latest.current && r.ok) setA(r);
    }, 300);
    return () => clearTimeout(t);
  }, [f]);
  const set = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const s = a?.summary;
  const filtered = Object.values(f).some((v) => v);
  return (
    <div className="space-y-4">
      <Link href="/profile" className="inline-flex min-h-11 items-center text-sm text-muted">‹ Profile</Link>
      <h1 className="text-2xl font-extrabold">Your stats</h1>

      <section aria-label="Filters" className="grid grid-cols-2 gap-2">
        <select aria-label="Outcome" className={field} value={f.outcome} onChange={set("outcome")}>
          <option value="">All outcomes</option>
          {Object.entries(OUTCOME_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Team" className={field} value={f.team} onChange={set("team")}>
          <option value="">All teams</option>
          {(a?.teams ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input aria-label="Batter" placeholder="Batter" className={field} value={f.batter} onChange={set("batter")} maxLength={60} />
        <input aria-label="Pitcher" placeholder="Pitcher" className={field} value={f.pitcher} onChange={set("pitcher")} maxLength={60} />
        <label className="text-xs text-muted">From<input type="date" className={`${field} mt-0.5 w-full`} value={f.from} onChange={set("from")} /></label>
        <label className="text-xs text-muted">To<input type="date" className={`${field} mt-0.5 w-full`} value={f.to} onChange={set("to")} /></label>
        {filtered && <button className="col-span-2 min-h-11 rounded-lg border border-line text-sm font-semibold" onClick={() => setF(empty)}>Clear filters</button>}
      </section>

      {!s ? <p className="text-muted">Loading…</p> : s.picks === 0 ? (
        <p className="rounded-2xl border border-line bg-navy-900 p-5 text-center text-sm text-muted" data-testid="no-picks">{filtered ? "No picks match these filters." : "No graded picks yet. Make some calls!"}</p>
      ) : (
        <>
          <section aria-label="Totals" className="grid grid-cols-3 gap-2 text-center" data-testid="totals">
            {([["Points", s.points.toLocaleString("en-US")], ["Accuracy", s.accuracy === null ? "—" : `${s.accuracy}%`], ["Correct", `${s.correct}/${s.graded}`],
               ["Games", s.games], ["Per game", s.avgPerGame ?? "—"], ["Best streak", s.longestStreak]] as const).map(([k, v]) => (
              <div key={k} className="rounded-xl border border-line bg-navy-900 p-2"><div className="text-[10px] uppercase tracking-wider text-muted">{k}</div><div className="text-lg font-extrabold tabular" data-testid={`stat-${k.toLowerCase().replace(" ", "-")}`}>{v}</div></div>
            ))}
          </section>
          {s.accuracy === null && <p className="text-center text-xs text-muted" data-testid="not-enough">Not enough data for accuracy yet: it shows after 20 graded picks.</p>}

          <section aria-label="Points over time" className="rounded-2xl border border-line bg-navy-900 p-4">
            <h2 className="mb-2 text-sm font-semibold">Points per day</h2>
            <PointsChart data={a!.series} />
          </section>

          <section aria-label="Bests" className="space-y-1 rounded-2xl border border-line bg-navy-900 p-4 text-sm">
            <h2 className="mb-1 font-semibold">Personal bests</h2>
            <p>Best game: {s.bestGame ? <Link className="underline" href={`/games/${s.bestGame.gameId}`}>{s.bestGame.away} @ {s.bestGame.home}, {d(s.bestGame.date)}</Link> : "—"}{s.bestGame && <span className="font-bold">: {s.bestGame.points}</span>}</p>
            <p>Best week: {s.bestWeek ? <>week of {d(s.bestWeek.start)}: <span className="font-bold">{s.bestWeek.points}</span></> : "—"}</p>
            <p>Best month: {s.bestMonth ? <>{new Date(`${s.bestMonth.start}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}: <span className="font-bold">{s.bestMonth.points}</span></> : "—"}</p>
          </section>

          <section aria-label="By outcome" className="rounded-2xl border border-line bg-navy-900 p-4">
            <h2 className="mb-2 text-sm font-semibold">By outcome</h2>
            <ul className="divide-y divide-line/60 text-sm" data-testid="by-outcome">
              {a!.byOutcome.map((o) => (
                <li key={o.outcome} className="flex justify-between py-2">
                  <span>{OUTCOME_WORDS[o.outcome]}</span>
                  <span className="tabular text-muted">{o.correct}/{o.picks}{o.accuracy !== null ? <span className="ml-2 font-bold text-white">{o.accuracy}%</span> : o.picks ? <span className="ml-2 text-xs">(not enough data)</span> : null}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
