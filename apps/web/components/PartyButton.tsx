"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { call, errorText } from "@/lib/social";

/** Start a watch party for this game (the host lands in the room with an invite code ready). */
export function PartyButton({ gameId, label }: { gameId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-end">
      <button type="button" disabled={busy} data-testid="start-party" className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50"
        onClick={async () => {
          setBusy(true);
          const r = await call<{ partyId: string }>("create_watch_party", { p_game: gameId, p_name: label });
          setBusy(false);
          if (!r.ok) return setErr(errorText(r.reason));
          router.push(`/parties/${r.partyId}`);
        }}>📺 Watch party</button>
      {err && <span role="alert" className="mt-1 text-xs text-red-200">{err}</span>}
    </span>
  );
}
