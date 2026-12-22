"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ensureSession, supabase } from "@/lib/supabase";
import { call, errorText, PERIODS, type Board, type Period } from "@/lib/social";
import { Segmented } from "./Segmented";
import { LeaderboardTable } from "./LeaderboardTable";

interface LeagueLite { id: string; name: string }
interface Comp { id: string; periodType: string; periodStart: string; periodEnd: string; entrants: number; myRank: number | null; winners: Array<{ displayName: string }> | null }

const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const compLabel = (c: Comp) =>
  c.periodType === "day" ? `Daily · ${fmt(c.periodStart)}` : c.periodType === "week" ? `Weekly · ${fmt(c.periodStart)}–${fmt(c.periodEnd)}` : `Season ${c.periodStart.slice(0, 4)}`;

/** Refetch when any at-bat settles (debounced), so standings move in real time. */
export function useSettlementRefresh(refresh: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`settlements-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "at_bats" }, (p) => {
        const state = (p.new as { state?: string }).state;
        if (state !== "SETTLED" && state !== "VOIDED") return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(refresh, 1500);
      })
      .subscribe();
    const onFocus = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onFocus);
    return () => { sb.removeChannel(ch); document.removeEventListener("visibilitychange", onFocus); if (timer.current) clearTimeout(timer.current); };
  }, [refresh]);
}

export function Leaderboards() {
  const [scope, setScope] = useState<string>("global"); // global | friends | <league id>
  const [period, setPeriod] = useState<Period>("week");
  const [leagues, setLeagues] = useState<LeagueLite[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [comps, setComps] = useState<Comp[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ensureSession().then(() => call<{ leagues: LeagueLite[] }>("my_leagues")).then((r) => r.ok && setLeagues(r.leagues));
  }, []);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const req = ++latest.current; // answers to older requests (a slower scope or period) are ignored
    const isLeague = scope !== "global" && scope !== "friends";
    const r = await call<Board>("get_leaderboard", {
      p_scope: isLeague ? "league" : scope, p_period: period, p_league: isLeague ? scope : null, p_date: null, p_limit: 50,
    });
    if (req !== latest.current) return;
    if (!r.ok) return setError(errorText(r.reason));
    setError(null);
    setBoard(r);
    if (scope !== "friends") {
      const c = await call<{ competitions: Comp[] }>("list_competitions", { p_scope: isLeague ? "league" : "global", p_league: isLeague ? scope : null, p_limit: 6 });
      if (req === latest.current) setComps(c.ok ? c.competitions : []);
    } else setComps([]);
  }, [scope, period]);

  useEffect(() => { load(); }, [load]);
  useSettlementRefresh(load);

  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-extrabold">Leaderboards</h1>
      <label className="block">
        <span className="sr-only">Leaderboard</span>
        <select value={scope} onChange={(e) => setScope(e.target.value)} data-testid="scope"
          className="min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base font-semibold">
          <option value="global">🌎 Everyone</option>
          <option value="friends">👥 Friends</option>
          {leagues.map((l) => <option key={l.id} value={l.id}>🏆 {l.name}</option>)}
        </select>
      </label>
      <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
      {error && <p className="text-sm text-red-200">{error}</p>}
      {board ? (
        <LeaderboardTable board={board} empty={
          scope === "friends"
            ? <>No friends yet. <Link href="/friends" className="text-accent underline">Find friends</Link></>
            : <>No points yet for this period. <Link href="/?view=live" className="text-accent underline">Make a pick</Link></>
        } />
      ) : <p className="text-muted">Loading…</p>}

      {comps.length > 0 && (
        <section aria-label="Recent champions" className="rounded-2xl border border-line bg-navy-900 p-4">
          <h2 className="mb-2 text-sm font-semibold">Recent champions</h2>
          <ul className="divide-y divide-line/60 text-sm" data-testid="champions">
            {comps.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{(c.winners ?? []).map((w) => w.displayName).join(", ") || "—"}</span>
                  <span className="block text-xs text-muted">{compLabel(c)} · {c.entrants} fans</span>
                </span>
                {c.myRank && <span className="shrink-0 text-xs text-muted">You: #{c.myRank}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-center text-[11px] text-muted">Bragging rights only: no prizes, no real money.</p>
    </div>
  );
}
