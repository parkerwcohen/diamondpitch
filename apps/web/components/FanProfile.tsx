"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { accuracy } from "@dp/baseball";
import { call, errorText } from "@/lib/social";
import { Avatar } from "./Avatar";
import type { Achievement } from "@/lib/retention";

interface Profile {
  username: string; displayName: string; avatarColor: string; favoriteTeam: string | null; isSelf: boolean; relationship: string; visible: boolean;
  points: { total: number; season: number; week: number } | null;
  stats: { graded: number; correct: number; current_streak: number; longest_streak: number } | null;
}
interface H2H { atBats: { sharedAtBats: number; bothCorrect: number; onlyMe: number; onlyThem: number; bothWrong: number }; games: { wins: number; losses: number; ties: number }; seasonPoints: { me: number; them: number } }

const btn = "min-h-12 rounded-xl px-4 font-semibold";
const REASONS: Array<[string, string]> = [["username", "Offensive name"], ["harassment", "Harassment"], ["cheating", "Cheating"], ["spam", "Spam"], ["other", "Something else"]];

export function FanProfile({ username }: { username: string }) {
  const [p, setP] = useState<Profile | null>(null);
  const [h2h, setH2h] = useState<H2H | null>(null);
  const [badges, setBadges] = useState<Achievement[]>([]);
  const [missing, setMissing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState("username");
  const [details, setDetails] = useState("");

  const load = useCallback(async () => {
    const r = await call<Profile>("get_profile", { p_username: username });
    if (!r.ok) { setMissing(true); return; }
    setP(r);
    if (r.relationship === "friend") {
      const h = await call<H2H>("get_head_to_head", { p_username: username });
      setH2h(h.ok ? h : null);
    } else setH2h(null);
  }, [username]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    call<{ achievements: Achievement[] }>("get_achievements", { p_username: username }).then((r) => setBadges(r.ok ? r.achievements.filter((a) => a.earnedAt) : []));
  }, [username]);

  async function act(fn: string, args: Record<string, unknown>, done: string) {
    const r = await call(fn, args);
    setMsg(r.ok ? done : errorText(r.reason));
    await load();
  }

  if (missing) return <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center"><p className="font-semibold">Fan not found</p><Link href="/friends" className="mt-2 inline-block text-accent underline">Back to friends</Link></div>;
  if (!p) return <p className="text-muted">Loading…</p>;
  const acc = p.stats ? accuracy(p.stats.correct, p.stats.graded) : null;

  return (
    <div className="space-y-4">
      <section className="flex items-center gap-3 rounded-2xl border border-line bg-navy-900 p-4">
        <Avatar name={p.displayName} color={p.avatarColor} size="lg" />
        <div className="min-w-0">
          <h1 className="truncate text-xl font-extrabold" data-testid="fan-name">{p.displayName}</h1>
          <p className="truncate text-sm text-muted">@{p.username}{p.favoriteTeam ? ` · ${p.favoriteTeam} fan` : ""}</p>
        </div>
      </section>
      {msg && <p role="status" data-testid="fan-message" className="rounded-xl border border-line bg-navy-900 p-3 text-sm">{msg}</p>}

      {!p.isSelf && (
        <div className="grid grid-cols-2 gap-2">
          {p.relationship === "none" && <button className={`${btn} col-span-2 bg-white text-ink`} onClick={() => act("send_friend_request", { p_username: username }, "Friend request sent.")}>Add friend</button>}
          {p.relationship === "pending_in" && <button className={`${btn} col-span-2 bg-white text-ink`} onClick={() => act("send_friend_request", { p_username: username }, "You're now friends!")}>Accept friend request</button>}
          {p.relationship === "pending_out" && <p className="col-span-2 text-center text-sm text-muted" data-testid="relationship">Friend request sent</p>}
          {p.relationship === "friend" && <button className={`${btn} border border-line`} onClick={() => confirm("Remove this friend?") && act("remove_friend", { p_username: username }, "Removed from friends.")}>Remove friend</button>}
          {p.relationship !== "blocked" && <button className={`${btn} border border-line ${p.relationship === "friend" ? "" : "col-span-2"}`} onClick={() => confirm("Block this fan? You won't see each other and they can't send you requests.") && act("block_user", { p_username: username }, "Blocked.")}>Block</button>}
          {p.relationship === "blocked" && <button className={`${btn} col-span-2 border border-line`} onClick={() => act("unblock_user", { p_username: username }, "Unblocked.")}>Unblock</button>}
        </div>
      )}

      {badges.length > 0 && (
        <section aria-label="Achievements" className="rounded-2xl border border-line bg-navy-900 p-4" data-testid="fan-badges">
          <h2 className="mb-1 text-sm font-semibold">{badges.length} {badges.length === 1 ? "achievement" : "achievements"}</h2>
          <ul className="flex flex-wrap gap-2 text-2xl">{badges.map((b) => <li key={b.code} title={b.name}><span aria-hidden>{b.icon}</span><span className="sr-only">{b.name}</span></li>)}</ul>
        </section>
      )}
      {h2h && (
        <section aria-label="Head to head" className="rounded-2xl border border-line bg-navy-900 p-4" data-testid="h2h">
          <h2 className="mb-2 text-sm font-semibold">Head to head</h2>
          <div className="grid grid-cols-3 text-center">
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Games W-L-T</div><div className="text-xl font-extrabold tabular-nums" data-testid="h2h-record">{h2h.games.wins}-{h2h.games.losses}-{h2h.games.ties}</div></div>
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Your season</div><div className="text-xl font-extrabold tabular-nums">{h2h.seasonPoints.me}</div></div>
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Their season</div><div className="text-xl font-extrabold tabular-nums">{h2h.seasonPoints.them}</div></div>
          </div>
          <p className="mt-3 text-center text-xs text-muted">
            {h2h.atBats.sharedAtBats} shared at-bats: you alone were right {h2h.atBats.onlyMe}×, they alone {h2h.atBats.onlyThem}×, both {h2h.atBats.bothCorrect}×.
          </p>
        </section>
      )}

      <section aria-label="Stats" className="rounded-2xl border border-line bg-navy-900 p-4">
        {p.visible && p.points && p.stats ? (
          <div className="grid grid-cols-3 text-center">
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Season</div><div className="text-xl font-extrabold tabular-nums">{p.points.season}</div></div>
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Accuracy</div><div className="text-xl font-extrabold tabular-nums">{acc === null ? "—" : `${Math.round(acc * 1000) / 10}%`}</div></div>
            <div><div className="text-[10px] uppercase tracking-wider text-muted">Best streak</div><div className="text-xl font-extrabold tabular-nums">{p.stats.longest_streak}</div></div>
          </div>
        ) : p.visible ? <p className="text-center text-sm text-muted">No picks yet.</p>
          : <p className="text-center text-sm text-muted" data-testid="private">This fan keeps their stats private.</p>}
      </section>

      {!p.isSelf && (
        <div>
          {!reporting ? (
            <button className="min-h-11 w-full text-sm text-muted underline" onClick={() => setReporting(true)}>Report this fan</button>
          ) : (
            <form className="space-y-2 rounded-2xl border border-line bg-navy-900 p-4" onSubmit={async (e) => {
              e.preventDefault();
              await act("report_user", { p_username: username, p_reason: reason, p_details: details || null }, "Thanks. Our team will review it.");
              setReporting(false); setDetails("");
            }}>
              <label className="block text-sm font-medium">Reason
                <select value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3">
                  {REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className="block text-sm font-medium">Details (optional)
                <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={500} rows={3} className="mt-1 w-full rounded-xl border border-line bg-navy-950 p-3" />
              </label>
              <button className={`${btn} w-full bg-white text-ink`}>Send report</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
