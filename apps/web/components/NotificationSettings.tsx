"use client";
import { useEffect, useState } from "react";
import { NOTIFICATION_LABELS } from "@/lib/notifications";
import { call, errorText } from "@/lib/social";

interface Pref { type: string; in_app: boolean; push: boolean }
type PushState = "unsupported" | "needs-install" | "not-configured" | "denied" | "off" | "on" | "busy";

const VAPID = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
function b64ToBytes(s: string) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function NotificationSettings() {
  const [prefs, setPrefs] = useState<Pref[] | null>(null);
  const [push, setPush] = useState<PushState>("busy");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    call<{ types: Pref[] }>("get_notification_preferences").then((r) => r.ok && setPrefs(r.types));
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        // iPhone: push only works once the app is added to the Home Screen (iOS 16.4+).
        const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
        return setPush(ios ? "needs-install" : "unsupported");
      }
      if (!VAPID) return setPush("not-configured");
      if (Notification.permission === "denied") return setPush("denied");
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      setPush((await reg?.pushManager.getSubscription()) ? "on" : "off");
    })();
  }, []);

  async function toggle(type: string, channel: "in_app" | "push", value: boolean) {
    setPrefs((p) => p?.map((x) => (x.type === type ? { ...x, [channel]: value } : x)) ?? null);
    const r = await call("set_notification_preference", { p_type: type, p_channel: channel, p_enabled: value });
    if (!r.ok) setMsg(errorText(r.reason));
  }

  async function enablePush() {
    setPush("busy");
    try {
      if ((await Notification.requestPermission()) !== "granted") return setPush("denied");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID) });
      const j = sub.toJSON();
      const r = await call("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth });
      if (!r.ok) { setMsg(errorText(r.reason)); return setPush("off"); }
      setPush("on");
    } catch { setMsg("Couldn't turn on notifications on this device."); setPush("off"); }
  }
  async function disablePush() {
    setPush("busy");
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) { await call("delete_push_subscription", { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
    setPush("off");
  }

  const pushNote: Record<PushState, string> = {
    unsupported: "This browser can't show push notifications.",
    "needs-install": "On iPhone, add Diamond Pitch to your Home Screen (Share › Add to Home Screen), open it from there, then turn this on.",
    "not-configured": "Push notifications aren't set up on this server yet.",
    denied: "Notifications are blocked for this site. Allow them in your browser or phone settings.",
    off: "Get results, invites and streaks even when the app is closed.",
    on: "On for this device.",
    busy: "",
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Notification settings</h1>
      <section className="rounded-2xl border border-line bg-navy-900 p-4" aria-label="Push notifications">
        <div className="flex items-center justify-between gap-3">
          <div><p className="font-semibold">Push on this device</p><p className="text-sm text-muted" data-testid="push-note">{pushNote[push]}</p></div>
          {push === "off" && <button className="min-h-11 shrink-0 rounded-lg bg-white px-4 font-bold text-ink" onClick={enablePush}>Turn on</button>}
          {push === "on" && <button className="min-h-11 shrink-0 rounded-lg border border-line px-4 font-semibold" onClick={disablePush}>Turn off</button>}
        </div>
      </section>
      {msg && <p role="alert" className="text-sm text-red-200">{msg}</p>}
      {prefs && (
        <table className="w-full overflow-hidden rounded-2xl border border-line bg-navy-900 text-sm" data-testid="prefs">
          <thead><tr className="text-left text-xs text-muted"><th className="p-3 font-medium">Type</th><th className="w-16 p-3 text-center font-medium">In app</th><th className="w-16 p-3 text-center font-medium">Push</th></tr></thead>
          <tbody className="divide-y divide-line/60">
            {prefs.map((p) => {
              const [label, hint] = NOTIFICATION_LABELS[p.type] ?? [p.type, ""];
              return (
                <tr key={p.type} data-type={p.type}>
                  <td className="p-3"><span className="block font-medium">{label}</span>{hint && <span className="block text-xs text-muted">{hint}</span>}</td>
                  {(["in_app", "push"] as const).map((ch) => (
                    <td key={ch} className="p-1 text-center">
                      <label className="inline-flex h-11 w-11 cursor-pointer items-center justify-center">
                        <input type="checkbox" className="h-5 w-5 accent-white" checked={p[ch]} onChange={(e) => toggle(p.type, ch, e.target.checked)}
                          aria-label={`${label}: ${ch === "push" ? "push" : "in app"}`} />
                      </label>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="text-xs text-muted">Email notifications are coming later.</p>
    </div>
  );
}
