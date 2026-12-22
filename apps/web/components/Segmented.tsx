"use client";

/** A row of big toggle buttons (44px+ tap targets). */
export function Segmented<T extends string>({ options, value, onChange, label }: {
  options: Array<[T, string]>; value: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="grid gap-1 rounded-xl border border-line bg-navy-950 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={`min-h-11 truncate rounded-lg px-2 text-sm font-semibold ${value === v ? "bg-white text-ink" : "text-muted"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}
