"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ensureSession, supabase } from "@/lib/supabase";
import { call } from "@/lib/social";

/** Header bell with the unread count; updates live when a notification arrives. */
export function NotificationBell() {
  const [unread, setUnread] = useState(0);
  const path = usePathname();
  const load = useCallback(async () => {
    const r = await call<{ unread: number }>("get_notifications", { p_before: null, p_limit: 1 });
    if (r.ok) setUnread(r.unread);
  }, []);
  useEffect(() => { if (!path?.startsWith("/s/")) load(); }, [load, path]);
  useEffect(() => {
    let ch: ReturnType<ReturnType<typeof supabase>["channel"]> | null = null;
    let alive = true;
    if (window.location.pathname.startsWith("/s/")) return;
    ensureSession().then((uid) => {
      if (!alive) return;
      ch = supabase().channel(`notes-${uid}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${uid}` }, () => load())
        .subscribe();
    }).catch(() => {});
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { alive = false; window.removeEventListener("focus", onFocus); if (ch) supabase().removeChannel(ch); };
  }, [load]);
  if (path?.startsWith("/s/")) return null; // public share pages: don't create a guest account just for viewing
  return (
    <Link href="/notifications" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative inline-flex h-11 w-11 items-center justify-center rounded-full" data-testid="bell">
      <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && <span className="absolute right-0.5 top-0.5 min-w-5 rounded-full bg-live px-1 text-center text-[11px] font-black leading-5" data-testid="unread">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
