"use client";
import Link from "next/link";
import { ShareButton } from "./ShareButton";
import { useCallback, useEffect, useState } from "react";
import { OUTCOME_LABELS, type Outcome } from "@dp/baseball";
import { ensureSession, supabase } from "@/lib/supabase";

const PAGE = 30;
const COLUMNS = `id, outcome, status, points_if_correct, points_awarded, picked_at, void_reason, game_id,
  at_bat:at_bats(inning, half, result_description, batter:players!at_bats_batter_id_fkey(full_name)),
  game:games(official_date, home:teams!games_home_team_id_fkey(abbreviation), away:teams!games_away_team_id_fkey(abbreviation))`;

interface Row {
  id: string; outcome: Outcome; status: string; points_if_correct: number; points_awarded: number; picked_at: string; void_reason: string | null; game_id: string;
  at_bat: { inning: number | null; half: string | null; result_description: string | null; batter: { full_name: string } | null } | null;
  game: { official_date: string; home: { abbreviation: string } | null; away: { abbreviation: string } | null } | null;
}

const STATUS: Record<string, { label: string; cls: string }> = {
  won: { label: "Correct", cls: "bg-win/15 text-green-200" },
  lost: { label: "Missed", cls: "bg-loss/15 text-red-200" },
  void: { label: "Void", cls: "bg-white/10 text-muted" },
  late: { label: "Late", cls: "bg-white/10 text-muted" },
  locked: { label: "Locked", cls: "bg-amber-400/15 text-amber-200" },
  open: { label: "Open", cls: "bg-accent/15 text-blue-200" },
};

export function HistoryList() {
  const [rows, setRows] = useState<Row[]>([]);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const more = useCallback(async (offset: number) => {
    setLoading(true);
    const uid = await ensureSession();
    const { data, error } = await supabase().from("predictions").select(COLUMNS).eq("user_id", uid)
      .order("picked_at", { ascending: false }).range(offset, offset + PAGE - 1);
    setLoading(false);
    if (error) return setError(true);
    const page = (data ?? []) as unknown as Row[];
    setRows((r) => (offset === 0 ? page : [...r, ...page]));
    if (page.length < PAGE) setDone(true);
  }, []);

  useEffect(() => { more(0); }, [more]);

  if (error) return <p className="text-red-200">Couldn&apos;t load your picks. Try again.</p>;
  if (!loading && rows.length === 0) {
    return (
      <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
        <p className="font-semibold">No picks yet</p>
        <p className="mt-1 text-sm text-muted">Open a live game and call the next at-bat.</p>
        <Link href="/?view=live" className="mt-3 inline-flex min-h-11 items-center rounded-xl bg-white px-4 font-bold text-ink">Find a live game</Link>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <ul className="space-y-2" data-testid="history-list">
        {rows.map((r) => {
          const s = STATUS[r.status] ?? STATUS.open!;
          const g = r.game;
          const half = r.at_bat?.half === "top" ? "▲" : r.at_bat?.half === "bottom" ? "▼" : "";
          return (
            <li key={r.id} className="rounded-xl border border-line bg-navy-900 p-3" data-testid="history-row" data-status={r.status}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{OUTCOME_LABELS[r.outcome]} <span className="font-normal text-muted">· {r.at_bat?.batter?.full_name ?? "Batter"}</span></p>
                  <p className="truncate text-xs text-muted">
                    <Link href={`/games/${r.game_id}`} className="underline">{g?.away?.abbreviation} @ {g?.home?.abbreviation}</Link>
                    {" · "}{g?.official_date}{r.at_bat?.inning ? ` · ${half}${r.at_bat.inning}` : ""}
                  </p>
                  {r.at_bat?.result_description && <p className="mt-1 line-clamp-2 text-xs text-muted">{r.at_bat.result_description}</p>}
                </div>
                <div className="shrink-0 text-right">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${s.cls}`}>{s.label}</span>
                  <p className="mt-1 text-sm font-extrabold tabular-nums">
                    {r.status === "won" ? `+${r.points_awarded}` : r.status === "open" || r.status === "locked" ? `+${r.points_if_correct}?` : "0"}
                  </p>
                  {r.status === "won" && <ShareButton kind="call" refId={r.id} label="Share" className="mt-1 min-h-9 px-2 text-xs" />}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {!done && (
        <button onClick={() => more(rows.length)} disabled={loading} className="min-h-12 w-full rounded-xl border border-line font-semibold disabled:opacity-50">
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
