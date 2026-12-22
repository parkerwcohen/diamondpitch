"use client";
import { ActivityFeed } from "./ActivityFeed";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { call, errorText } from "@/lib/social";
import { Avatar } from "./Avatar";

interface Fan { username: string; displayName: string; avatarColor: string }
interface Friend extends Fan { seasonPoints: number; streak: number }
interface Req extends Fan { id: string }
interface Lists { friends: Friend[]; incoming: Req[]; outgoing: Req[]; blocked: Array<{ username: string; displayName: string }> }
interface Hit extends Fan { relationship: string }

const btn = "min-h-11 rounded-lg px-3 text-sm font-semibold";

export function FriendsView() {
  const [lists, setLists] = useState<Lists | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call<Lists>("list_friends");
    if (r.ok) setLists(r);
    else setMsg(errorText(r.reason));
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(async () => {
      const r = await call<{ results: Hit[] }>("search_users", { p_query: q });
      if (r.ok) setHits(r.results); else setMsg(errorText(r.reason));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  async function act(fn: string, args: Record<string, unknown>, done?: string) {
    const r = await call(fn, args);
    setMsg(r.ok ? done ?? null : errorText(r.reason));
    await load();
    if (q.trim().length >= 2) {
      const s = await call<{ results: Hit[] }>("search_users", { p_query: q });
      if (s.ok) setHits(s.results);
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Friends</h1>
      {msg && <p role="status" data-testid="friends-message" className="rounded-xl border border-line bg-navy-900 p-3 text-sm">{msg}</p>}

      <section aria-label="Find fans" className="space-y-2">
        <label htmlFor="search" className="text-sm font-medium">Find fans by username or name</label>
        <input id="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. chipper" autoCapitalize="none" autoCorrect="off"
          className="min-h-12 w-full rounded-xl border border-line bg-navy-950 px-3 text-base" />
        {hits.length > 0 && (
          <ul className="divide-y divide-line/60 rounded-2xl border border-line bg-navy-900" data-testid="search-results">
            {hits.map((h) => (
              <li key={h.username} className="flex items-center gap-3 px-3 py-2">
                <Link href={`/u/${h.username}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={h.displayName} color={h.avatarColor} size="sm" />
                  <span className="min-w-0"><span className="block truncate font-semibold">{h.displayName}</span><span className="block truncate text-xs text-muted">@{h.username}</span></span>
                </Link>
                {h.relationship === "none" && <button className={`${btn} bg-white text-ink`} onClick={() => act("send_friend_request", { p_username: h.username }, "Request sent.")}>Add</button>}
                {h.relationship === "pending_in" && <button className={`${btn} bg-white text-ink`} onClick={() => act("send_friend_request", { p_username: h.username }, "You're now friends!")}>Accept</button>}
                {h.relationship === "pending_out" && <span className="text-xs text-muted">Requested</span>}
                {h.relationship === "friend" && <span className="text-xs text-win">Friends</span>}
              </li>
            ))}
          </ul>
        )}
        {q.trim().length >= 2 && hits.length === 0 && <p className="text-sm text-muted">No fans found. Fans need a username to be found.</p>}
      </section>

      {lists && lists.incoming.length > 0 && (
        <section aria-label="Friend requests" className="rounded-2xl border border-accent/40 bg-navy-900 p-3">
          <h2 className="mb-1 text-sm font-semibold">Requests</h2>
          <ul className="divide-y divide-line/60" data-testid="incoming">
            {lists.incoming.map((r) => (
              <li key={r.id} className="flex items-center gap-2 py-2">
                <Avatar name={r.displayName} color={r.avatarColor} size="sm" />
                <span className="min-w-0 flex-1 truncate font-semibold">{r.displayName}</span>
                <button className={`${btn} bg-white text-ink`} onClick={() => act("respond_friend_request", { p_request: r.id, p_accept: true }, "You're now friends!")}>Accept</button>
                <button className={`${btn} border border-line`} onClick={() => act("respond_friend_request", { p_request: r.id, p_accept: false })}>Decline</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Your friends" className="rounded-2xl border border-line bg-navy-900">
        <h2 className="px-3 pt-3 text-sm font-semibold">Your friends {lists ? `(${lists.friends.length})` : ""}</h2>
        {!lists ? <p className="p-3 text-muted">Loading…</p> : lists.friends.length === 0 ? (
          <p className="p-3 text-sm text-muted">No friends yet. Search above, or share your username from your profile.</p>
        ) : (
          <ul className="divide-y divide-line/60" data-testid="friends-list">
            {lists.friends.map((f) => (
              <li key={f.username}>
                <Link href={`/u/${f.username}`} className="flex min-h-14 items-center gap-3 px-3">
                  <Avatar name={f.displayName} color={f.avatarColor} size="sm" />
                  <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{f.displayName}</span><span className="block text-xs text-muted">@{f.username}{f.streak > 1 ? ` · 🔥${f.streak}` : ""}</span></span>
                  <span className="text-right text-sm font-bold tabular-nums">{f.seasonPoints.toLocaleString("en-US")}<span className="block text-[10px] font-normal text-muted">season</span></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {lists && lists.outgoing.length > 0 && (
        <section aria-label="Sent requests" className="rounded-2xl border border-line bg-navy-900 p-3">
          <h2 className="mb-1 text-sm font-semibold">Sent</h2>
          <ul className="divide-y divide-line/60">
            {lists.outgoing.map((r) => (
              <li key={r.id} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate">{r.displayName} <span className="text-xs text-muted">@{r.username}</span></span>
                <button className={`${btn} border border-line`} onClick={() => act("cancel_friend_request", { p_request: r.id })}>Cancel</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {lists && lists.blocked.length > 0 && (
        <details className="rounded-2xl border border-line bg-navy-900 p-3">
          <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">Blocked ({lists.blocked.length})</summary>
          <ul className="divide-y divide-line/60">
            {lists.blocked.map((b) => (
              <li key={b.username} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate">{b.displayName}</span>
                <button className={`${btn} border border-line`} onClick={() => act("unblock_user", { p_username: b.username }, "Unblocked.")}>Unblock</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <section aria-label="Friends activity" className="space-y-2">
        <h2 className="text-sm font-semibold">Activity</h2>
        <ActivityFeed scope="friends" empty="Big calls, streaks and wins from you and your friends show up here." />
      </section>
    </div>
  );
}
