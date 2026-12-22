"use client";
import { useState } from "react";

export interface DayPoint { date: string; points: number; graded: number; correct: number }
const SERIES = "#338ced"; // validated (dataviz validator) on the card surface #0c1426: lightness, chroma, 3:1 contrast
const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Points per day: one series, so no legend. Tap or hover a bar for the day; a table view sits underneath. */
export function PointsChart({ data }: { data: DayPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (data.length < 2) return <p className="text-sm text-muted" data-testid="chart-empty">Not enough data for a chart yet: play on at least two days.</p>;
  const W = 340, H = 150, padL = 32, padB = 20, padT = 8;
  const max = Math.max(...data.map((d) => d.points), 1);
  const nice = Math.ceil(max / 50) * 50 || 50;
  const slot = (W - padL) / data.length;
  const barW = Math.max(2, Math.min(24, slot - 2)); // 2px surface gap between bars
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / nice);
  const h = hover !== null ? data[hover] : null;
  return (
    <figure className="space-y-2">
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Points per day, ${data.length} days, best ${max}`} data-testid="points-chart"
          onMouseLeave={() => setHover(null)}>
          {[0, nice / 2, nice].map((t) => (
            <g key={t}>
              <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="rgb(148 163 184 / .15)" strokeWidth={1} />
              <text x={padL - 6} y={y(t) + 3} textAnchor="end" fontSize="9" fill="rgb(148 163 184)">{t}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = padL + i * slot + (slot - barW) / 2, top = y(d.points), base = y(0), r = Math.min(4, barW / 2, base - top);
            return (
              <g key={d.date}>
                {d.points > 0 && (
                  <path fill={SERIES} opacity={hover === null || hover === i ? 1 : 0.45}
                    d={`M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${base} Z`} />
                )}
                {/* hit target: the whole column, wider than the bar */}
                <rect x={padL + i * slot} y={padT} width={slot} height={H - padT - padB} fill="transparent"
                  onMouseEnter={() => setHover(i)} onClick={() => setHover(hover === i ? null : i)} />
              </g>
            );
          })}
          <line x1={padL} x2={W} y1={y(0)} y2={y(0)} stroke="rgb(148 163 184 / .4)" strokeWidth={1} />
          <text x={padL} y={H - 5} fontSize="9" fill="rgb(148 163 184)">{fmt(data[0]!.date)}</text>
          <text x={W} y={H - 5} fontSize="9" textAnchor="end" fill="rgb(148 163 184)">{fmt(data.at(-1)!.date)}</text>
        </svg>
        {h && (
          <div role="status" className="pointer-events-none absolute top-0 whitespace-nowrap rounded-lg border border-line bg-ink/95 px-2 py-1 text-xs shadow-lg"
            style={hover! > data.length / 2
              ? { right: `${100 - ((padL + hover! * slot) / W) * 100 + 1}%` } // to the left of the bar
              : { left: `${((padL + (hover! + 1) * slot) / W) * 100 + 1}%` }} data-testid="chart-tip">
            <div className="font-semibold">{fmt(h.date)}</div>
            <div>{h.points} pts · {h.correct}/{h.graded} correct</div>
          </div>
        )}
      </div>
      <details className="text-xs">
        <summary className="min-h-11 cursor-pointer py-3 text-muted">Show as table</summary>
        <table className="w-full text-left tabular" data-testid="chart-table">
          <thead><tr className="text-muted"><th className="py-1 font-medium">Day</th><th className="font-medium">Points</th><th className="font-medium">Correct</th></tr></thead>
          <tbody>{[...data].reverse().map((d) => <tr key={d.date} className="border-t border-line/50"><td className="py-1">{fmt(d.date)}</td><td>{d.points}</td><td>{d.correct}/{d.graded}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}
