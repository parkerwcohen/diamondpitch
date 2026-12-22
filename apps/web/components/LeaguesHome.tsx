"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AVATAR_COLORS } from "@/lib/profile";
import { call, errorText } from "@/lib/social";
import { LeagueBadge } from "./LeagueBadge";

interface L { id: string; name: string; color: string; role: string; members: number }
const field = "min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base";

export function LeaguesHome() {
  const router = useRouter();
  const [leagues, setLeagues] = useState<L[] | null>(null);
  const [code, setCode] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState("navy");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { call<{ leagues: L[] }>("my_leagues").then((r) => setLeagues(r.ok ? r.leagues : [])); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await call<{ leagueId: string }>("create_league", { p_name: name, p_description: description, p_color: color });
    setBusy(false);
    if (!r.ok) return setMsg(errorText(r.reason));
    router.push(`/leagues/${r.leagueId}`);
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Leagues</h1>
      {msg && <p role="alert" data-testid="leagues-message" className="rounded-xl border border-loss/40 bg-loss/10 p-3 text-sm text-red-100">{msg}</p>}

      <section aria-label="Your leagues">
        {!leagues ? <p className="text-muted">Loading…</p> : leagues.length === 0 ? (
          <div className="rounded-2xl border border-line bg-navy-900 p-5 text-center">
            <p className="font-semibold">Play with your crew</p>
            <p className="mt-1 text-sm text-muted">Start a private league for friends, family or your group chat, or join one with a code.</p>
          </div>
        ) : (
          <ul className="space-y-2" data-testid="my-leagues">
            {leagues.map((l) => (
              <li key={l.id}>
                <Link href={`/leagues/${l.id}`} className="flex min-h-16 items-center gap-3 rounded-2xl border border-line bg-navy-900 p-3">
                  <LeagueBadge name={l.name} color={l.color} />
                  <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{l.name}</span>
                    <span className="block text-xs text-muted">{l.members} {l.members === 1 ? "member" : "members"}{l.role !== "member" ? ` · ${l.role}` : ""}</span></span>
                  <span aria-hidden className="text-muted">›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) router.push(`/leagues/join/${encodeURIComponent(code.trim().toUpperCase())}`); }}>
        <label htmlFor="code" className="sr-only">Invite code</label>
        <input id="code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Invite code" autoCapitalize="characters" autoCorrect="off" maxLength={8}
          className={`${field} flex-1 uppercase tracking-widest`} />
        <button className="min-h-12 rounded-xl border border-line px-4 font-semibold">Join</button>
      </form>

      {!creating ? (
        <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink" onClick={() => setCreating(true)}>Create a league</button>
      ) : (
        <form onSubmit={create} className="space-y-3 rounded-2xl border border-line bg-navy-900 p-4" aria-label="Create a league">
          <label className="block text-sm font-medium">League name
            <input className={`${field} mt-1`} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required name="league_name" />
          </label>
          <label className="block text-sm font-medium">Description (optional)
            <input className={`${field} mt-1`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} name="league_description" />
          </label>
          <fieldset>
            <legend className="text-sm font-medium">Color</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {Object.entries(AVATAR_COLORS).map(([k, hex]) => (
                <button type="button" key={k} aria-label={k} aria-pressed={color === k} onClick={() => setColor(k)}
                  className={`h-11 w-11 rounded-full ring-2 ${color === k ? "ring-white" : "ring-transparent"}`} style={{ background: hex }} />
              ))}
            </div>
          </fieldset>
          <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink disabled:opacity-50" disabled={busy}>{busy ? "Creating…" : "Create league"}</button>
        </form>
      )}
      <p className="text-center text-[11px] text-muted">Free to play. No entry fees, no prizes, no real money.</p>
    </div>
  );
}
