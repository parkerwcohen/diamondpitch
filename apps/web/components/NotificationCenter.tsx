"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { notificationHref } from "@/lib/notifications";
import { call } from "@/lib/social";

interface Item { id: string; type: string; title: string; body: string | null; data: Record<string, unknown>; read: boolean; createdAt: string }

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function NotificationCenter() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [done, setDone] = useState(false);
  async function load(before: string | null) {
    const r = await call<{ items: Item[] }>("get_notifications", { p_before: before, p_limit: 30 });
    if (!r.ok) return;
    setItems((prev) => (before ? [...(prev ?? []), ...r.items] : r.items));
    if (r.items.length < 30) setDone(true);
  }
  useEffect(() => {
    // Show what's new, then mark it read (the bold stays until you leave).
    load(null).then(() => call("mark_notifications_read", { p_ids: null }))
      .then(() => window.dispatchEvent(new Event("dp:notifications-read"))); // the bell updates its count
  }, []);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-extrabold">Notifications</h1>
        <Link href="/settings/notifications" className="inline-flex min-h-11 items-center text-sm text-accent underline">Settings</Link>
      </div>
      {!items ? <p className="text-muted">Loading…</p> : items.length === 0 ? (
        <div className="rounded-2xl border border-line bg-navy-900 p-6 text-center">
          <p className="font-semibold">All caught up</p>
          <p className="mt-1 text-sm text-muted">Game results, friend requests, invites and streaks show up here.</p>
        </div>
      ) : (
        <ul className="divide-y divide-line/60 overflow-hidden rounded-2xl border border-line bg-navy-900" data-testid="notifications">
          {items.map((n) => (
            <li key={n.id}>
              <Link href={notificationHref(n.type, n.data)} className="flex gap-3 px-4 py-3" data-unread={n.read ? undefined : ""}>
                {!n.read && <span aria-label="unread" className="mt-2 h-2 w-2 shrink-0 rounded-full bg-live" />}
                <span className="min-w-0 flex-1">
                  <span className={`block ${n.read ? "font-medium" : "font-bold"}`}>{n.title}</span>
                  {n.body && <span className="block text-sm text-muted">{n.body}</span>}
                </span>
                <span className="shrink-0 text-xs text-muted">{ago(n.createdAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items && items.length > 0 && !done && (
        <button className="min-h-12 w-full rounded-xl border border-line font-semibold" onClick={() => load(items.at(-1)!.createdAt)}>Load more</button>
      )}
    </div>
  );
}
