"use client";
import { useCallback, useEffect, useState } from "react";
import { call } from "@/lib/social";
import { supabase } from "@/lib/supabase";
import { Segmented } from "./Segmented";

type Role = "admin" | "moderator";
type Tab = "overview" | "reports" | "games" | "fans";
const card = "rounded-2xl border border-line bg-navy-900 p-4";
const btn = "min-h-11 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-40";
const danger = "min-h-11 rounded-lg bg-red-500/20 px-3 text-sm font-semibold text-red-100 disabled:opacity-40";
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
const REASONS: Record<string, string> = {
  forbidden: "You don't have permission for that.", not_found: "Not found.", reason_required: "Give a reason (3+ characters).",
  already_pending: "A void is already waiting for the worker.", already_voided: "Already voided.", nothing_to_void: "Nothing to void yet.",
  not_paused_by_admin: "Paused by the feed or weather, not by an admin: it resumes by itself.", self: "You can't do that to yourself.",
  is_admin: "Remove their admin role first.", invalid: "That isn't valid.",
};
const say = (r: { ok: boolean; reason?: string }, ok: string) => (r.ok ? ok : REASONS[r.reason ?? ""] ?? "Something went wrong.");

async function suspend(userId: string, hours: number, reason: string) {
  const { data } = await supabase().auth.getSession();
  const res = await fetch("/api/admin/suspend", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify({ userId, hours, reason }),
  });
  return (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; reason?: string };
}

export function AdminView() {
  const [role, setRole] = useState<Role | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("overview");
  const [flash, setFlash] = useState("");
  useEffect(() => { call<{ role: Role | null }>("get_my_admin_role").then((r) => setRole(r.ok ? r.role : null)); }, []);
  if (role === undefined) return <p className="text-muted">Loading…</p>;
  if (!role) return <p className="text-muted" data-testid="admin-denied">This page is for Diamond Pitch staff.</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between"><h1 className="text-2xl font-extrabold">Admin</h1><span className="text-xs uppercase tracking-wider text-muted">{role}</span></div>
      <Segmented label="Admin section" value={tab} onChange={(t) => { setTab(t); setFlash(""); }}
        options={[["overview", "Overview"], ["reports", "Reports"], ["games", "Games"], ["fans", "Fans"]]} />
      {flash && <p role="status" className="rounded-lg bg-white/10 p-3 text-sm" data-testid="admin-flash">{flash}</p>}
      {tab === "overview" && <Overview />}
      {tab === "reports" && <Reports onFlash={setFlash} />}
      {tab === "games" && <Games role={role} onFlash={setFlash} />}
      {tab === "fans" && <Fans role={role} onFlash={setFlash} />}
    </div>
  );
}

interface OverviewData {
  fans: number; newFans24h: number; activeFans24h: number; picks24h: number; openReports: number; pushBacklog: number; pendingVoids: number;
  liveGames: Array<{ id: string; away: string; home: string; inning: number | null; half: string | null; feedState: string; pausedReason: string | null; lagMs: number | null; errors: number | null; lastSuccess: string | null }>;
  recentActions: Array<{ actor: string; action: string; entity: string; entityId: string; at: string }>;
}
function Overview() {
  const [d, setD] = useState<OverviewData | null>(null);
  useEffect(() => { const load = () => call<OverviewData>("admin_overview").then((r) => r.ok && setD(r)); load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, []);
  if (!d) return <p className="text-muted">Loading…</p>;
  const tiles: Array<[string, number]> = [["Fans", d.fans], ["New (24h)", d.newFans24h], ["Active (24h)", d.activeFans24h], ["Picks (24h)", d.picks24h],
    ["Open reports", d.openReports], ["Push queue", d.pushBacklog], ["Voids waiting", d.pendingVoids]];
  return (
    <div className="space-y-4" data-testid="admin-overview">
      <div className="grid grid-cols-2 gap-2">
        {tiles.map(([k, v]) => <div key={k} className="rounded-xl border border-line bg-navy-900 p-3"><div className="text-[11px] uppercase tracking-wider text-muted">{k}</div><div className="text-2xl font-extrabold tabular" data-testid={`tile-${k}`}>{v.toLocaleString("en-US")}</div></div>)}
      </div>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Live feeds</h2>
        {d.liveGames.length === 0 ? <p className="text-sm text-muted">No games live.</p> : (
          <ul className="divide-y divide-line/60 text-sm">
            {d.liveGames.map((g) => (
              <li key={g.id} className="flex flex-wrap justify-between gap-1 py-2">
                <span className="font-semibold">{g.away} @ {g.home} {g.half === "top" ? "▲" : "▼"}{g.inning}</span>
                <span className={g.feedState === "ok" ? "text-green-300" : "text-amber-200"}>
                  {g.feedState === "ok" ? "OK" : `${g.feedState}${g.pausedReason ? ` (${g.pausedReason})` : ""}`}
                  {g.lagMs !== null ? ` · ${(g.lagMs / 1000).toFixed(1)}s lag` : ""}{g.errors ? ` · ${g.errors} errors` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Recent actions</h2>
        <ul className="space-y-1 text-xs text-muted">
          {d.recentActions.map((a, i) => <li key={i}><span className="text-white">{a.action.replaceAll("_", " ")}</span> · {a.entity} · {a.actor.startsWith("admin:") ? "staff" : a.actor} · {ago(a.at)}</li>)}
        </ul>
      </section>
    </div>
  );
}

interface Report { id: string; reason: string; details: string | null; createdAt: string; reporter: { username: string }; reported: { id: string; username: string; displayName: string; openReports: number; suspendedUntil: string | null }; message: { id: string; body: string; deleted: boolean } | null }
function Reports({ onFlash }: { onFlash: (s: string) => void }) {
  const [status, setStatus] = useState<"open" | "actioned" | "dismissed">("open");
  const [list, setList] = useState<Report[] | null>(null);
  const load = useCallback(() => call<{ reports: Report[] }>("admin_reports", { p_status: status, p_limit: 50 }).then((r) => setList(r.ok ? r.reports : [])), [status]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<{ ok: boolean; reason?: string }>, ok: string) => { onFlash(say(await fn(), ok)); load(); };
  return (
    <div className="space-y-3">
      <Segmented label="Report status" value={status} onChange={setStatus} options={[["open", "Open"], ["actioned", "Actioned"], ["dismissed", "Dismissed"]]} />
      {!list ? <p className="text-muted">Loading…</p> : list.length === 0 ? <p className="text-sm text-muted" data-testid="no-reports">No {status} reports.</p> : (
        <ul className="space-y-3" data-testid="reports">
          {list.map((r) => (
            <li key={r.id} className={card} data-report={r.id}>
              <div className="flex justify-between text-xs text-muted"><span className="uppercase tracking-wider">{r.reason}</span><span>{ago(r.createdAt)}</span></div>
              <p className="mt-1 font-semibold">{r.reported.displayName} <span className="text-muted">@{r.reported.username}</span>{r.reported.openReports > 1 && <span className="ml-1 text-amber-200">· {r.reported.openReports} open reports</span>}</p>
              {r.message && <blockquote className={`mt-2 rounded-lg bg-navy-950 p-2 text-sm ${r.message.deleted ? "line-through opacity-60" : ""}`}>{r.message.body}</blockquote>}
              {r.details && <p className="mt-1 text-sm text-muted">“{r.details}”</p>}
              <p className="mt-1 text-xs text-muted">Reported by @{r.reporter.username}</p>
              {status === "open" && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {r.message && !r.message.deleted && <button className={btn} onClick={() => act(() => call("admin_delete_message", { p_message: r.message!.id }), "Message deleted.")}>Delete message</button>}
                  <button className={btn} onClick={() => act(() => call("admin_reset_username", { p_user: r.reported.id }), "Name reset.")}>Reset name</button>
                  <button className={danger} onClick={() => act(() => suspend(r.reported.id, 72, `report ${r.id}: ${r.reason}`), "Suspended for 3 days.")}>Suspend 3 days</button>
                  <button className={btn} onClick={() => act(() => call("admin_resolve_report", { p_report: r.id, p_status: "actioned", p_note: null }), "Marked actioned.")}>Done</button>
                  <button className={btn} onClick={() => act(() => call("admin_resolve_report", { p_report: r.id, p_status: "dismissed", p_note: null }), "Dismissed.")}>Dismiss</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Game { id: string; away: string; home: string; status: string; start: string; feedState: string; pausedReason: string | null; isReplay: boolean; picks: number }
interface AB { id: string; index: number; inning: number | null; half: string | null; state: string; outcome: string | null; batter: string | null; picks: number; adminVoided: boolean; pendingVoid: boolean; voidReason: string | null }
const etToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
function Games({ role, onFlash }: { role: Role; onFlash: (s: string) => void }) {
  const [date, setDate] = useState(etToday());
  const [games, setGames] = useState<Game[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => call<{ games: Game[] }>("admin_games", { p_date: date }).then((r) => setGames(r.ok ? r.games : [])), [date]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-3">
      <label className="block text-xs text-muted">Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-0.5 min-h-11 w-full rounded-lg border border-line bg-navy-950 px-2 text-sm" /></label>
      {!games ? <p className="text-muted">Loading…</p> : games.length === 0 ? <p className="text-sm text-muted">No games that day.</p> : (
        <ul className="space-y-2" data-testid="admin-games">
          {games.map((g) => (
            <li key={g.id} className={card} data-game={g.id}>
              <div className="flex items-center justify-between gap-2">
                <button className="min-h-11 text-left font-semibold" onClick={() => setOpen(open === g.id ? null : g.id)} aria-expanded={open === g.id}>
                  {g.away} @ {g.home}{g.isReplay ? " (replay)" : ""} <span className="text-sm font-normal text-muted">· {g.status} · {g.picks} picks</span>
                </button>
                {role === "admin" && !["final", "cancelled", "postponed"].includes(g.status) && (
                  g.feedState === "paused" && g.pausedReason === "admin"
                    ? <button className={btn} onClick={async () => { onFlash(say(await call("admin_pause_game", { p_game: g.id, p_pause: false }), "Picks resumed.")); load(); }}>Resume picks</button>
                    : <button className={danger} onClick={async () => { onFlash(say(await call("admin_pause_game", { p_game: g.id, p_pause: true }), "Picks paused for this game.")); load(); }}>Pause picks</button>
                )}
              </div>
              {g.feedState !== "ok" && <p className="text-xs text-amber-200">Picks paused ({g.pausedReason ?? g.feedState})</p>}
              {open === g.id && <AtBats gameId={g.id} role={role} onFlash={onFlash} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AtBats({ gameId, role, onFlash }: { gameId: string; role: Role; onFlash: (s: string) => void }) {
  const [list, setList] = useState<AB[] | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const load = useCallback(() => call<{ atBats: AB[] }>("admin_game_at_bats", { p_game: gameId }).then((r) => setList(r.ok ? r.atBats : [])), [gameId]);
  useEffect(() => { load(); }, [load]);
  if (!list) return <p className="mt-2 text-sm text-muted">Loading…</p>;
  return (
    <ul className="mt-2 divide-y divide-line/60 text-sm" data-testid="admin-at-bats">
      {list.map((a) => (
        <li key={a.id} className="py-2" data-ab={a.index}>
          <div className="flex items-center justify-between gap-2">
            <span>{a.half === "top" ? "▲" : "▼"}{a.inning} {a.batter ?? "?"} <span className="text-muted">· {a.adminVoided ? "voided by admin" : a.outcome ?? a.state.toLowerCase()} · {a.picks} picks</span></span>
            {role === "admin" && !a.adminVoided && !["UPCOMING", "CANCELLED"].includes(a.state) && (
              a.pendingVoid ? <span className="text-xs text-amber-200">void waiting…</span>
                : <button className={btn} onClick={() => { setVoiding(voiding === a.id ? null : a.id); setReason(""); }}>Void</button>
            )}
          </div>
          {voiding === a.id && (
            <form className="mt-2 flex gap-2" onSubmit={async (e) => {
              e.preventDefault();
              const r = await call("admin_request_void", { p_at_bat: a.id, p_reason: reason });
              onFlash(say(r, "Void requested. The worker reverses points within a few seconds and tells the fans."));
              if (r.ok) { setVoiding(null); load(); }
            }}>
              <input aria-label="Reason for voiding" required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder="Reason (fans see this)" className="min-h-11 flex-1 rounded-lg border border-line bg-navy-950 px-2" />
              <button className={danger}>Confirm void</button>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
}

interface Fan { id: string; username: string; displayName: string; createdAt: string; suspendedUntil: string | null; role: Role | null; points: number; picks: number; reportsAgainst: number }
function Fans({ role, onFlash }: { role: Role; onFlash: (s: string) => void }) {
  const [query, setQuery] = useState("");
  const [list, setList] = useState<Fan[] | null>(null);
  const search = useCallback(async () => { if (query.trim().length < 2) return; const r = await call<{ users: Fan[] }>("admin_find_user", { p_query: query }); setList(r.ok ? r.users : []); }, [query]);
  const act = async (p: Promise<{ ok: boolean; reason?: string }>, ok: string) => { onFlash(say(await p, ok)); search(); };
  return (
    <div className="space-y-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <input aria-label="Find a fan" placeholder="Username or name" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={60}
          className="min-h-11 flex-1 rounded-lg border border-line bg-navy-950 px-2 text-sm" />
        <button className={btn}>Search</button>
      </form>
      {list && (list.length === 0 ? <p className="text-sm text-muted">No fans found.</p> : (
        <ul className="space-y-2" data-testid="admin-fans">
          {list.map((f) => {
            const suspended = f.suspendedUntil && Date.parse(f.suspendedUntil) > Date.now();
            return (
              <li key={f.id} className={card} data-fan={f.username}>
                <p className="font-semibold">{f.displayName} <span className="text-muted">@{f.username}</span>{f.role && <span className="ml-1 text-xs uppercase text-accent">{f.role}</span>}</p>
                <p className="text-xs text-muted">{f.points.toLocaleString("en-US")} pts · {f.picks} picks · {f.reportsAgainst} reports · joined {ago(f.createdAt)}</p>
                {suspended && <p className="text-xs text-red-200" data-testid="suspended">Suspended until {new Date(f.suspendedUntil!).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
                {!f.role && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button className={btn} onClick={() => act(call("admin_reset_username", { p_user: f.id }), "Name reset.")}>Reset name</button>
                    {suspended
                      ? <button className={btn} onClick={() => act(suspend(f.id, 0, "lifted by staff"), "Suspension lifted.")}>Lift suspension</button>
                      : <button className={danger} onClick={() => act(suspend(f.id, 72, "staff action"), "Suspended for 3 days.")}>Suspend 3 days</button>}
                    {role === "admin" && <button className={btn} onClick={() => act(call("admin_set_role", { p_username: f.username, p_role: "moderator" }), "Now a moderator.")}>Make moderator</button>}
                  </div>
                )}
                {f.role && role === "admin" && (
                  <button className={`${btn} mt-2`} onClick={() => act(call("admin_set_role", { p_username: f.username, p_role: null }), "Role removed.")}>Remove role</button>
                )}
              </li>
            );
          })}
        </ul>
      ))}
    </div>
  );
}
