"use client";
import { useState } from "react";
import { call, errorText } from "@/lib/social";

/**
 * Makes a share card (a frozen snapshot) and opens the phone's share sheet.
 * Shares the image itself where the phone allows (Instagram Stories, Messages), else the link.
 */
export function ShareButton({ kind, refId, label = "Share", className = "" }: { kind: "call" | "game" | "streak" | "season" | "achievement"; refId?: string; label?: string; className?: string }) {
  const [state, setState] = useState<"idle" | "busy" | "copied" | string>("idle");
  async function go() {
    setState("busy");
    const r = await call<{ id: string }>("create_share_card", { p_kind: kind, p_ref: refId ?? null });
    if (!r.ok) { setState(errorText(r.reason)); return; }
    const url = `${window.location.origin}/s/${r.id}`;
    const text = kind === "call" ? "CALLED IT. Think you can call the next at-bat?" : "Think you can beat me? Call every at-bat on Diamond Pitch.";
    try {
      const img = await fetch(`/api/card/${r.id}?size=story`).then((x) => (x.ok ? x.blob() : null)).catch(() => null);
      const file = img ? new File([img], "diamond-pitch.png", { type: "image/png" }) : null;
      if (file && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], text: `${text} ${url}` }); setState("idle"); return; }
      if (navigator.share) { await navigator.share({ title: "Diamond Pitch", text, url }); setState("idle"); return; }
    } catch { /* cancelled */ setState("idle"); return; }
    await navigator.clipboard?.writeText(`${text} ${url}`).catch(() => {});
    setState("copied");
    setTimeout(() => setState("idle"), 2000);
  }
  const msg = state !== "idle" && state !== "busy" && state !== "copied" ? state : null;
  return (
    <span className="inline-flex flex-col items-end">
      <button type="button" onClick={go} disabled={state === "busy"} data-testid={`share-${kind}`}
        className={`min-h-11 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50 ${className}`}>
        {state === "busy" ? "…" : state === "copied" ? "Link copied!" : label}
      </button>
      {msg && <span role="alert" className="mt-1 text-xs text-red-200">{msg}</span>}
    </span>
  );
}
