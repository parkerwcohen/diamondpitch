"use client";
import Link from "next/link";
import { Avatar } from "./Avatar";
import type { Board, BoardRow } from "@/lib/social";

function Movement({ m }: { m: number | null }) {
  if (m === null || m === 0) return <span className="w-6 text-center text-xs text-muted" aria-label="no change">–</span>;
  return m > 0
    ? <span className="anim-rise w-6 text-center text-xs font-bold text-win" aria-label={`up ${m}`}>▲{m}</span>
    : <span className="anim-drop w-6 text-center text-xs font-bold text-loss" aria-label={`down ${-m}`}>▼{-m}</span>;
}

function Row({ r }: { r: BoardRow }) {
  const body = (
    <>
      <span className="w-7 text-right text-sm font-extrabold tabular-nums">{r.rank}</span>
      <Movement m={r.movement} />
      <Avatar name={r.displayName} color={r.avatarColor} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{r.displayName}{r.isSelf && <span className="ml-1 text-xs text-accent">(you)</span>}</span>
        <span className="block truncate text-xs text-muted">
          {r.accuracy === null ? `${r.correct}/${r.graded} correct` : `${Math.round(r.accuracy * 1000) / 10}% accuracy`}
          {r.streak > 1 ? ` · 🔥${r.streak}` : ""}
        </span>
      </span>
      <span className="text-right text-base font-extrabold tabular-nums">{r.points.toLocaleString("en-US")}</span>
    </>
  );
  const cls = `flex min-h-14 items-center gap-2 px-3 ${r.isSelf ? "bg-accent/10" : ""}`;
  return (
    <li data-testid="board-row" data-self={r.isSelf || undefined}>
      {r.username && !r.isSelf ? <Link href={`/u/${r.username}`} className={cls}>{body}</Link> : <div className={cls}>{body}</div>}
    </li>
  );
}

export function LeaderboardTable({ board, empty }: { board: Board; empty: React.ReactNode }) {
  if (!board.rows.length) return <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center text-sm text-muted">{empty}</div>;
  const meShown = board.rows.some((r) => r.isSelf);
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-navy-900">
      <ol className="divide-y divide-line/60" data-testid="leaderboard">
        {board.rows.map((r) => <Row key={`${r.username}-${r.rank}-${r.displayName}`} r={r} />)}
      </ol>
      {!meShown && board.me && (
        <ol className="border-t-2 border-line" aria-label="Your position"><Row r={board.me} /></ol>
      )}
      <p className="border-t border-line/60 px-3 py-2 text-center text-[11px] text-muted">
        {board.total} {board.total === 1 ? "fan" : "fans"} · accuracy shows after 20 graded picks
      </p>
    </div>
  );
}
