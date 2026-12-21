"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const GAMES = [
  { pk: "776258", label: "Braves @ Tigers · Sep 20, 2025" },
  { pk: "776257", label: "Yankees @ Orioles · Sep 20, 2025" },
  { pk: "776233", label: "Giants @ Dodgers · Sep 20, 2025" },
];

export function DevReplayPanel() {
  const router = useRouter();
  const [pk, setPk] = useState(GAMES[0]!.pk);
  const [speed, setSpeed] = useState(10);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function start() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/dev/replay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ gamePk: pk, speed }) });
      const json = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(json.error ?? json));
      router.push(`/games/${json.gameId}`);
    } catch (e) {
      setErr(String(e)); setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-dashed border-line p-4">
      <h2 className="text-sm font-bold">Replay a real game <span className="font-normal text-muted">(dev only)</span></h2>
      <p className="mt-1 text-xs text-muted">Plays a finished 2025 game as if it were live, with the real timing sped up.</p>
      <div className="mt-3 grid gap-2">
        <select aria-label="Game" value={pk} onChange={(e) => setPk(e.target.value)} className="min-h-11 rounded-xl border border-line bg-navy-900 px-3">
          {GAMES.map((g) => <option key={g.pk} value={g.pk}>{g.label}</option>)}
        </select>
        <div className="flex gap-2" role="group" aria-label="Speed">
          {[1, 10, 30, 60].map((s) => (
            <button key={s} onClick={() => setSpeed(s)} aria-pressed={speed === s}
              className={`min-h-11 flex-1 rounded-xl border text-sm font-semibold ${speed === s ? "border-accent bg-accent/15" : "border-line"}`}>{s}×</button>
          ))}
        </div>
        <button onClick={start} disabled={busy} className="min-h-12 rounded-xl bg-white font-bold text-ink disabled:opacity-60">
          {busy ? "Starting…" : "Start replay"}
        </button>
        {err && <p className="text-xs text-loss">{err}</p>}
      </div>
    </section>
  );
}
