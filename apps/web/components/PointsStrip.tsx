"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ensureSession, supabase } from "@/lib/supabase";

type Points = { total: number; today: number; week: number; season: number };

/** Home summary. Numbers come from my_summary(), which sums the ledger on the server. */
export function PointsStrip() {
  const [p, setP] = useState<Points | null>(null);
  useEffect(() => {
    ensureSession()
      .then(() => supabase().rpc("my_summary"))
      .then(({ data }) => data && setP((data as { points: Points }).points));
  }, []);
  if (!p) return <div className="h-[58px]" aria-hidden />;
  return (
    <Link href="/profile" aria-label="My points" data-testid="points-strip"
      className="grid grid-cols-4 gap-1 rounded-2xl border border-line bg-navy-900 p-2 text-center">
      {([["Today", p.today], ["Week", p.week], ["Season", p.season], ["Total", p.total]] as const).map(([label, v]) => (
        <span key={label}>
          <span className="block text-[10px] uppercase tracking-wider text-muted">{label}</span>
          <span className="block text-base font-extrabold tabular-nums">{v.toLocaleString("en-US")}</span>
        </span>
      ))}
    </Link>
  );
}
