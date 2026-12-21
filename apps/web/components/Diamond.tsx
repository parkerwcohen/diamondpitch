export function Diamond({ runners, outs, balls, strikes }: {
  runners: { first: boolean; second: boolean; third: boolean }; outs: number; balls: number; strikes: number;
}) {
  const base = (x: number, y: number, on: boolean, label: string) => (
    <rect x={x - 9} y={y - 9} width={18} height={18} transform={`rotate(45 ${x} ${y})`} rx={2}
      className={on ? "fill-amber-300 stroke-amber-200 transition-colors duration-300" : "fill-navy-800 stroke-line transition-colors duration-300"} strokeWidth={2}>
      <title>{label}: {on ? "runner" : "empty"}</title>
    </rect>
  );
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 100 80" className="h-20 w-24" role="img"
        aria-label={`Runners: ${[runners.first && "first", runners.second && "second", runners.third && "third"].filter(Boolean).join(", ") || "none"}`}>
        {base(50, 18, runners.second, "Second")}
        {base(78, 44, runners.first, "First")}
        {base(22, 44, runners.third, "Third")}
        <path d="M44 66 h12 v6 l-6 6 l-6 -6 z" className="fill-white/80" />
      </svg>
      <div className="space-y-1.5 text-xs">
        <Dots label="B" n={balls} max={4} on="bg-win" />
        <Dots label="S" n={strikes} max={3} on="bg-amber-400" />
        <Dots label="O" n={outs} max={3} on="bg-loss" />
      </div>
    </div>
  );
}

function Dots({ label, n, max, on }: { label: string; n: number; max: number; on: string }) {
  return (
    <div className="flex items-center gap-1.5" aria-label={`${label === "B" ? "Balls" : label === "S" ? "Strikes" : "Outs"}: ${n}`}>
      <span className="w-3 font-bold text-muted">{label}</span>
      {Array.from({ length: max - (label === "B" ? 1 : label === "S" ? 1 : 0) }, (_, i) => (
        <span key={i} className={`h-2.5 w-2.5 rounded-full ${i < n ? on : "bg-navy-700"}`} />
      ))}
    </div>
  );
}
