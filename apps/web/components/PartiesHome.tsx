"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { call } from "@/lib/social";

interface P { id: string; name: string; gameId: string; ended: boolean; role: string; members: number; game: { away: string; home: string; status: string } }

export function PartiesHome() {
  const router = useRouter();
  const [parties, setParties] = useState<P[] | null>(null);
  const [code, setCode] = useState("");
  useEffect(() => { call<{ parties: P[] }>("my_watch_parties").then((r) => setParties(r.ok ? r.parties : [])); }, []);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Watch parties</h1>
      <p className="text-sm text-muted">Call one game together: picks are revealed at the first pitch, with a party leaderboard and chat. To start one, open a game and tap <span className="font-semibold text-white">Watch party</span>.</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) router.push(`/parties/join/${encodeURIComponent(code.trim().toUpperCase())}`); }}>
        <label htmlFor="pcode" className="sr-only">Party code</label>
        <input id="pcode" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Party code" maxLength={8} autoCapitalize="characters" autoCorrect="off"
          className="min-h-12 flex-1 rounded-xl border border-line bg-navy-950 px-3 text-base uppercase tracking-widest" />
        <button className="min-h-12 rounded-xl border border-line px-4 font-semibold">Join</button>
      </form>
      {!parties ? <p className="text-muted">Loading…</p> : parties.length === 0 ? (
        <p className="rounded-2xl border border-line bg-navy-900 p-5 text-center text-sm text-muted">No parties yet.</p>
      ) : (
        <ul className="space-y-2" data-testid="my-parties">
          {parties.map((p) => (
            <li key={p.id}>
              <Link href={`/parties/${p.id}`} className="flex min-h-16 items-center gap-3 rounded-2xl border border-line bg-navy-900 p-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{p.name}</span>
                  <span className="block text-xs text-muted">{p.game.away} @ {p.game.home} · {p.members} {p.members === 1 ? "fan" : "fans"}{p.role === "host" ? " · host" : ""}</span>
                </span>
                {p.ended ? <span className="text-xs text-muted">Ended</span> : p.game.status === "live" ? <span className="text-xs font-bold text-live">● LIVE</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
