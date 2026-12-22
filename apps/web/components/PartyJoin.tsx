"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call, errorText } from "@/lib/social";

interface Preview { partyId: string; name: string; host: string; members: number; ended: boolean; isMember: boolean; game: { away: string; home: string; status: string } }

export function PartyJoin({ code }: { code: string }) {
  const router = useRouter();
  const [p, setP] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { call<Preview>("party_preview", { p_code: code }).then((r) => (r.ok ? setP(r) : setError(r.reason === "not_found" ? "We couldn't find that party." : errorText(r.reason)))); }, [code]);
  async function join() {
    setBusy(true);
    const r = await call<{ partyId: string }>("join_watch_party", { p_code: code });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.reason));
    router.push(`/parties/${r.partyId}`);
  }
  if (error) return (
    <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <p className="font-semibold" data-testid="join-error">{error}</p>
      <Link href="/parties" className="mt-3 inline-block text-accent underline">Watch parties</Link>
    </div>
  );
  if (!p) return <p className="text-muted">Loading…</p>;
  return (
    <div className="space-y-4 rounded-2xl border border-line bg-navy-900 p-6 text-center">
      <p className="text-sm text-muted">{p.host} invited you to a watch party</p>
      <h1 className="text-2xl font-extrabold" data-testid="join-name">{p.name}</h1>
      <p className="text-sm">{p.game.away} @ {p.game.home} · {p.members} {p.members === 1 ? "fan" : "fans"}</p>
      {p.ended ? <p className="text-muted">This party has ended.</p> : p.isMember
        ? <Link href={`/parties/${p.partyId}`} className="flex min-h-12 items-center justify-center rounded-xl bg-white font-bold text-ink">Open party</Link>
        : <button className="min-h-12 w-full rounded-xl bg-white font-bold text-ink disabled:opacity-50" onClick={join} disabled={busy}>{busy ? "Joining…" : "Join party"}</button>}
      <p className="text-[11px] text-muted">Free to play. No real money.</p>
    </div>
  );
}
