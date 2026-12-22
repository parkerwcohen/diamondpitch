"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, errorText } from "@/lib/social";
import { LeagueBadge } from "./LeagueBadge";

interface Preview { leagueId: string; name: string; description: string; color: string; members: number; isMember: boolean }

export function LeagueJoin({ code }: { code: string }) {
  const router = useRouter();
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call<Preview>("league_preview", { p_code: code }).then((r) => (r.ok ? setP(r) : setError(errorText(r.reason)))); }, [code]);

  async function join() {
    setBusy(true);
    const r = await call<{ leagueId: string }>("join_league", { p_code: code });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.reason));
    router.push(`/leagues/${r.leagueId}`);
  }

  if (error) return (
    <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <p className="font-semibold" data-testid="join-error">{error}</p>
      <p className="mt-1 text-sm text-muted">Check the code with whoever invited you. Codes change if a league admin resets them.</p>
      <Link href="/leagues" className="mt-3 inline-block text-accent underline">Back to leagues</Link>
    </div>
  );
  if (!p) return <p className="text-muted">Loading…</p>;
  return (
    <div className="space-y-4 rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <div className="flex justify-center"><LeagueBadge name={p.name} color={p.color} size="lg" /></div>
      <div>
        <p className="text-sm text-muted">You're invited to</p>
        <h1 className="text-2xl font-extrabold" data-testid="join-name">{p.name}</h1>
        {p.description && <p className="mt-1 text-sm text-muted">{p.description}</p>}
        <p className="mt-1 text-xs text-muted">{p.members} {p.members === 1 ? "member" : "members"}</p>
      </div>
      {p.isMember
        ? <Link href={`/leagues/${p.leagueId}`} className="flex min-h-12 items-center justify-center rounded-xl bg-white font-bold text-ink">You're in. Open league</Link>
        : <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink disabled:opacity-50" onClick={join} disabled={busy}>{busy ? "Joining…" : "Join league"}</button>}
      <p className="text-[11px] text-muted">Free to play. No real money.</p>
    </div>
  );
}
