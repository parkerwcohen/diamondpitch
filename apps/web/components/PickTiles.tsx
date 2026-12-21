"use client";
import { LABELS, OUTCOMES, type Outcome, type Snapshot } from "@/lib/types";

const pct = (p: number) => (p < 0.1 ? (p * 100).toFixed(1) : Math.round(p * 100).toString()) + "%";

export function PickTiles({ snapshot, selected, disabled, onPick, celebrate }: {
  snapshot: Snapshot | null; selected: Outcome | null; disabled: boolean; onPick: (o: Outcome) => void; celebrate: Outcome | null;
}) {
  return (
    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Pick the outcome of this at-bat">
      {OUTCOMES.map((o, i) => {
        const isSel = selected === o;
        return (
          <button
            key={o}
            type="button"
            onClick={() => onPick(o)}
            disabled={disabled || !snapshot}
            aria-pressed={isSel}
            data-outcome={o}
            className={[
              "relative flex min-h-[76px] flex-col justify-between rounded-2xl border p-3 text-left transition active:scale-[.98] disabled:cursor-not-allowed",
              i === 4 ? "col-span-2" : "",
              isSel ? "border-win bg-win/15 ring-2 ring-win anim-pop" : "border-line bg-navy-900 hover:border-accent/60",
              disabled && !isSel ? "opacity-50" : "",
              celebrate === o ? "anim-win" : "",
            ].join(" ")}
          >
            <span className="flex items-center justify-between">
              <span className="text-base font-extrabold">{LABELS[o]}</span>
              {isSel && <span className="rounded-full bg-win px-2 py-0.5 text-[10px] font-black text-ink">YOUR PICK</span>}
            </span>
            {snapshot ? (
              <span className="flex items-end justify-between text-sm">
                <span className="tabular text-muted">{pct(snapshot.probabilities[o])} · ×{snapshot.multipliers[o].toFixed(1)}</span>
                <span className="tabular text-lg font-black">+{snapshot.points[o]}</span>
              </span>
            ) : (
              <span className="text-sm text-muted">Odds when the batter is up</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
