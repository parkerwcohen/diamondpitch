"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { getMotionPref, setMotionPref, type MotionPref } from "@/lib/motion";
import { Segmented } from "./Segmented";

export function SettingsView() {
  const [motion, setMotion] = useState<MotionPref>("system");
  useEffect(() => setMotion(getMotionPref()), []);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Settings</h1>
      <section className="space-y-2 rounded-2xl border border-line bg-navy-900 p-4" aria-label="Animations">
        <p className="font-semibold">Animations</p>
        <p className="text-sm text-muted">Celebrations, the points ticker, rank arrows and the game-end recap. They never block taps.</p>
        <Segmented label="Animations" value={motion} onChange={(v) => { setMotion(v); setMotionPref(v); }}
          options={[["system", "Match phone"], ["on", "On"], ["off", "Off"]]} />
      </section>
      <nav className="divide-y divide-line/60 overflow-hidden rounded-2xl border border-line bg-navy-900">
        {([["/settings/notifications", "Notifications"], ["/profile", "Profile & privacy"], ["/account", "Account & sign in"]] as const).map(([href, label]) => (
          <Link key={href} href={href} className="flex min-h-14 items-center px-4 font-semibold">{label}<span aria-hidden className="ml-auto text-muted">›</span></Link>
        ))}
      </nav>
    </div>
  );
}
