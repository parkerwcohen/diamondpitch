"use client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { ensureSession, supabase } from "./supabase";

/**
 * Live updates over Supabase Broadcast (private topics; the database decides who may listen and nobody but
 * the server can send). One channel per topic, shared by every component on the page that listens to it.
 *   game:<id>    "game" (score/status), "at_bat" (state changes)      any signed-in fan
 *   scores       "settled" (any at-bat settled)                       any signed-in fan
 *   user:<id>    "notification"                                       that fan only
 *   party:<id>   "message", "party"                                   party members only
 */
type Handler = (payload: Record<string, unknown>) => void;
interface Entry { channel: RealtimeChannel | null; handlers: Map<string, Set<Handler>>; refs: number }
const topics = new Map<string, Entry>();

export function listen(topic: string, events: Record<string, Handler>): () => void {
  let e = topics.get(topic);
  if (!e) {
    const entry: Entry = { channel: null, handlers: new Map(), refs: 0 };
    e = entry;
    topics.set(topic, entry);
    ensureSession().then(() => {
      if (topics.get(topic) !== entry || entry.refs === 0) return; // unsubscribed before the session was ready
      const ch = supabase().channel(topic, { config: { private: true } });
      ch.on("broadcast", { event: "*" }, (msg) => {
        for (const h of entry.handlers.get(msg.event) ?? []) h((msg.payload ?? {}) as Record<string, unknown>);
      });
      // After a dropped connection comes back, updates sent meanwhile were missed: refresh every listener once
      // (spread out, since a server hiccup reconnects thousands of phones together).
      let joined = false;
      ch.subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        if (joined) for (const hs of entry.handlers.values()) for (const h of hs) jitter(() => h({ resync: true }), 3000);
        joined = true;
      });
      entry.channel = ch;
    }).catch(() => {});
  }
  const entry = e;
  entry.refs++;
  for (const [ev, h] of Object.entries(events)) {
    if (!entry.handlers.has(ev)) entry.handlers.set(ev, new Set());
    entry.handlers.get(ev)!.add(h);
  }
  return () => {
    for (const [ev, h] of Object.entries(events)) entry.handlers.get(ev)?.delete(h);
    if (--entry.refs > 0) return;
    topics.delete(topic);
    if (entry.channel) supabase().removeChannel(entry.channel);
  };
}

/** Spread refetches over up to `maxMs` so thousands of phones don't hit the server in the same instant. */
export const jitter = (fn: () => void, maxMs = 1200) => setTimeout(fn, Math.floor(Math.random() * maxMs));
