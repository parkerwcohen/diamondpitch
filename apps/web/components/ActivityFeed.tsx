"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { OUTCOME_WORDS } from "@/lib/notifications";
import { call } from "@/lib/social";
import { Avatar } from "./Avatar";
import { Reactions, type ReactionSummary } from "./Reactions";

interface Item {
  id: string; type: string; data: Record<string, any>; createdAt: string; isSelf: boolean; leagueName: string | null;
  actor: { username: string | null; displayName: string; avatarColor: string }; reactions: ReactionSummary;
}

function text(i: Item): string {
  const d = i.data;
  switch (i.type) {
    case "big_call": return `called a ${OUTCOME_WORDS[d.outcome]?.toLowerCase() ?? "big one"}${d.batter ? ` for ${d.batter}` : ""}: +${d.points}`;
    case "streak": return `is on a ${d.streak}-pick streak 🔥`;
    case "competition_won": return d.label ? `won the ${d.label} title${d.where && d.where !== "Diamond Pitch" ? ` in ${d.where}` : ""} 🏆` : `won a competition 🏆`;
    case "achievement": return `earned ${d.icon ?? "🏅"} ${d.name ?? "an achievement"}`;
    case "joined_league": return `joined ${d.leagueName ?? "the league"}`;
    case "party_won": return `won the "${d.partyName}" watch party with ${d.points} points`;
    default: return "did something great";
  }
}

export function ActivityFeed({ scope, league, empty }: { scope: "friends" | "league"; league?: string; empty: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    call<{ items: Item[] }>("get_feed", { p_scope: scope, p_league: league ?? null, p_before: null, p_limit: 20 }).then((r) => setItems(r.ok ? r.items : []));
  }, [scope, league]);
  if (!items) return <p className="text-sm text-muted">Loading…</p>;
  if (!items.length) return <p className="rounded-2xl border border-line bg-navy-900 p-4 text-center text-sm text-muted" data-testid="feed-empty">{empty}</p>;
  return (
    <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900" data-testid="feed">
      {items.map((i) => (
        <li key={i.id} className="flex gap-3 px-3 py-3">
          <Avatar name={i.actor.displayName} color={i.actor.avatarColor} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="text-sm">
              {i.actor.username && !i.isSelf ? <Link href={`/u/${i.actor.username}`} className="font-semibold">{i.actor.displayName}</Link> : <span className="font-semibold">{i.isSelf ? "You" : i.actor.displayName}</span>}{" "}
              {text(i)}
            </p>
            <Reactions target="activity" id={i.id} initial={i.reactions} picker={open === i.id} key={`${i.id}-${open === i.id}`} />
          </div>
          <button type="button" className="h-11 w-11 shrink-0 rounded-full text-muted" aria-label="React" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}>☺︎</button>
        </li>
      ))}
    </ul>
  );
}
