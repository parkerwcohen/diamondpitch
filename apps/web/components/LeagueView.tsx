"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AVATAR_COLORS } from "@/lib/profile";
import { call, errorText, PERIODS, type Board, type Period } from "@/lib/social";
import { ActivityFeed } from "./ActivityFeed";
import { Avatar } from "./Avatar";
import { LeagueBadge } from "./LeagueBadge";
import { LeaderboardTable } from "./LeaderboardTable";
import { Segmented } from "./Segmented";
import { compLabel, useSettlementRefresh } from "./Leaderboards";

interface Member { username: string | null; displayName: string; avatarColor: string; role: "owner" | "admin" | "member"; isSelf: boolean }
interface League { id: string; name: string; description: string; color: string; inviteCode: string; myRole: Member["role"]; memberLimit: number; members: Member[] }
interface Comp { id: string; periodType: string; periodStart: string; periodEnd: string; entrants: number; myRank: number | null; winners: Array<{ displayName: string }> | null }
type Tab = "standings" | "activity" | "members" | "settings";

const btn = "min-h-11 rounded-lg border border-line px-3 text-sm font-semibold";
const field = "min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base";

export function LeagueView({ id }: { id: string }) {
  const router = useRouter();
  const [league, setLeague] = useState<League | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<Tab>("standings");
  const [period, setPeriod] = useState<Period>("week");
  const [board, setBoard] = useState<Board | null>(null);
  const [comps, setComps] = useState<Comp[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadLeague = useCallback(async () => {
    const r = await call<League>("get_league", { p_league: id });
    if (!r.ok) { setMissing(true); return; }
    setLeague(r);
  }, [id]);
  const latest = useRef(0);
  const loadBoard = useCallback(async () => {
    const req = ++latest.current; // ignore answers to older requests (e.g. a previous period)
    const r = await call<Board>("get_leaderboard", { p_scope: "league", p_period: period, p_league: id, p_date: null, p_limit: 100 });
    if (req !== latest.current) return;
    if (r.ok) setBoard(r);
    const c = await call<{ competitions: Comp[] }>("list_competitions", { p_scope: "league", p_league: id, p_limit: 6 });
    setComps(c.ok ? c.competitions : []);
  }, [id, period]);
  useEffect(() => { loadLeague(); }, [loadLeague]);
  useEffect(() => { loadBoard(); }, [loadBoard]);
  useSettlementRefresh(loadBoard);

  async function act(fn: string, args: Record<string, unknown>, done: string) {
    const r = await call(fn, args);
    setMsg(r.ok ? done : errorText(r.reason));
    await loadLeague();
    await loadBoard();
    return r.ok;
  }

  if (missing) return (
    <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <p className="font-semibold">League not found</p>
      <p className="mt-1 text-sm text-muted">It may have been deleted, or you're not a member.</p>
      <Link href="/leagues" className="mt-2 inline-block text-accent underline">Back to leagues</Link>
    </div>
  );
  if (!league) return <p className="text-muted">Loading…</p>;
  const link = typeof window !== "undefined" ? `${window.location.origin}/leagues/join/${league.inviteCode}` : "";
  const canManage = league.myRole === "owner" || league.myRole === "admin";

  async function share() {
    const text = `Join my Diamond Pitch league "${league!.name}": call every at-bat with me. Code ${league!.inviteCode}`;
    if (navigator.share) {
      try { await navigator.share({ title: league!.name, text, url: link }); return; } catch { /* cancelled: fall back to copy */ }
    }
    await navigator.clipboard?.writeText(`${text} ${link}`).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-4">
      <Link href="/leagues" className="inline-flex min-h-11 items-center text-sm text-muted">‹ Leagues</Link>
      <section className="flex items-center gap-3">
        <LeagueBadge name={league.name} color={league.color} size="lg" />
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-extrabold" data-testid="league-name">{league.name}</h1>
          {league.description && <p className="truncate text-sm text-muted">{league.description}</p>}
          <p className="text-xs text-muted">{league.members.length}/{league.memberLimit} members · you're {league.myRole === "member" ? "a member" : `the ${league.myRole}`}</p>
        </div>
      </section>

      <section aria-label="Invite" className="flex items-center gap-2 rounded-2xl border border-line bg-navy-900 p-3">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] uppercase tracking-wider text-muted">Invite code</div>
          <div className="font-mono text-xl font-extrabold tracking-[0.2em]" data-testid="invite-code">{league.inviteCode}</div>
        </div>
        <button className="min-h-12 rounded-xl bg-white px-4 font-bold text-ink" onClick={share}>{copied ? "Copied!" : "Invite"}</button>
      </section>
      {msg && <p role="status" data-testid="league-message" className="rounded-xl border border-line bg-navy-900 p-3 text-sm">{msg}</p>}

      <Segmented label="Section" value={tab} onChange={setTab}
        options={[["standings", "Standings"], ["activity", "Activity"], ["members", "Members"], ["settings", "Settings"]]} />

      {tab === "standings" && (
        <div className="space-y-3">
          <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
          {board && <LeaderboardTable board={board} empty="No points yet." />}
          {comps.length > 0 && (
            <section aria-label="League champions" className="rounded-2xl border border-line bg-navy-900 p-4">
              <h2 className="mb-2 text-sm font-semibold">League champions</h2>
              <ul className="divide-y divide-line/60 text-sm">
                {comps.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                    <span className="min-w-0"><span className="block truncate font-medium">{(c.winners ?? []).map((w) => w.displayName).join(", ")}</span>
                      <span className="block text-xs text-muted">{compLabel(c)}</span></span>
                    {c.myRank && <span className="text-xs text-muted">You: #{c.myRank}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {tab === "activity" && <ActivityFeed scope="league" league={id} empty="Nothing yet. Joins, big calls and streaks from members show up here." />}

      {tab === "members" && (
        <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900" data-testid="members">
          {league.members.map((m) => (
            <li key={`${m.username}-${m.displayName}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <Avatar name={m.displayName} color={m.avatarColor} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{m.displayName}{m.isSelf && <span className="ml-1 text-xs text-accent">(you)</span>}</span>
                <span className="block text-xs capitalize text-muted">{m.role}</span>
              </span>
              {!m.isSelf && m.username && league.myRole === "owner" && (
                <>
                  {m.role === "member" && <button className={btn} onClick={() => act("set_league_role", { p_league: id, p_username: m.username, p_role: "admin" }, `${m.displayName} is now an admin.`)}>Make admin</button>}
                  {m.role === "admin" && <button className={btn} onClick={() => act("set_league_role", { p_league: id, p_username: m.username, p_role: "member" }, `${m.displayName} is now a member.`)}>Remove admin</button>}
                  <button className={btn} onClick={() => confirm(`Make ${m.displayName} the owner? You'll become an admin.`) && act("set_league_role", { p_league: id, p_username: m.username, p_role: "owner" }, `${m.displayName} is now the owner.`)}>Make owner</button>
                </>
              )}
              {!m.isSelf && m.username && ((league.myRole === "owner" && m.role !== "owner") || (league.myRole === "admin" && m.role === "member")) && (
                <button className={`${btn} text-red-200`} onClick={() => confirm(`Remove ${m.displayName} from the league?`) && act("remove_league_member", { p_league: id, p_username: m.username }, `${m.displayName} was removed.`)}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}

      {tab === "settings" && <LeagueSettings league={league} canManage={canManage} onAct={act} onGone={() => router.push("/leagues")} />}
    </div>
  );
}

function LeagueSettings({ league, canManage, onAct, onGone }: {
  league: League; canManage: boolean; onAct: (fn: string, args: Record<string, unknown>, done: string) => Promise<boolean>; onGone: () => void;
}) {
  const [name, setName] = useState(league.name);
  const [description, setDescription] = useState(league.description);
  const [color, setColor] = useState(league.color);
  return (
    <div className="space-y-3">
      {canManage && (
        <form className="space-y-3 rounded-2xl border border-line bg-navy-900 p-4" aria-label="League settings"
          onSubmit={(e) => { e.preventDefault(); onAct("update_league", { p_league: league.id, p_name: name, p_description: description, p_color: color }, "Saved."); }}>
          <label className="block text-sm font-medium">Name<input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
          <label className="block text-sm font-medium">Description<input className={`${field} mt-1`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} /></label>
          <div className="flex flex-wrap gap-2">
            {Object.entries(AVATAR_COLORS).map(([k, hex]) => (
              <button type="button" key={k} aria-label={k} aria-pressed={color === k} onClick={() => setColor(k)}
                className={`h-11 w-11 rounded-full ring-2 ${color === k ? "ring-white" : "ring-transparent"}`} style={{ background: hex }} />
            ))}
          </div>
          <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink">Save</button>
          <button type="button" className="min-h-12 w-full rounded-xl border border-line font-semibold"
            onClick={() => confirm("Make a new invite code? The old code and link stop working.") && onAct("rotate_league_code", { p_league: league.id }, "New invite code ready.")}>
            Reset invite code
          </button>
        </form>
      )}
      {league.myRole !== "owner" && (
        <button className="min-h-12 w-full rounded-xl border border-loss/40 font-semibold text-red-200"
          onClick={async () => { if (confirm("Leave this league?") && (await onAct("leave_league", { p_league: league.id }, "You left the league."))) onGone(); }}>
          Leave league
        </button>
      )}
      {league.myRole === "owner" && (
        <button className="min-h-12 w-full rounded-xl border border-loss/40 font-semibold text-red-200"
          onClick={async () => { if (confirm("Delete this league for everyone? Standings history goes with it.") && (await onAct("delete_league", { p_league: league.id }, "League deleted."))) onGone(); }}>
          Delete league
        </button>
      )}
    </div>
  );
}
