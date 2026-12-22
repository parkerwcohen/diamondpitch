"use client";
/** Animation setting: "system" follows the phone's Reduce Motion; "on"/"off" override it. Stored on this device. */
export type MotionPref = "system" | "on" | "off";
const KEY = "dp-motion";

export function getMotionPref(): MotionPref {
  try { const v = localStorage.getItem(KEY); return v === "on" || v === "off" ? v : "system"; } catch { return "system"; }
}
export function motionOff(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.motion === "off";
}
export function setMotionPref(p: MotionPref) {
  try { if (p === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, p); } catch { /* private mode */ }
  applyMotion();
}
export function applyMotion() {
  const p = getMotionPref();
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  document.documentElement.dataset.motion = p === "off" || (p === "system" && reduce) ? "off" : "on";
}
/** Runs before first paint (inline in <head>) so nothing animates for a fan who turned animations off. */
export const MOTION_BOOT = `try{var p=localStorage.getItem("${KEY}");var r=window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches;document.documentElement.dataset.motion=(p==="off"||(p!=="on"&&r))?"off":"on"}catch(e){}`;
