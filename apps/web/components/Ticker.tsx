"use client";
import { useEffect, useRef, useState } from "react";
import { motionOff } from "@/lib/motion";

/** Counts up to a new value. The exact number is always in the DOM for screen readers and tests. */
export function Ticker({ value, testId, className = "" }: { value: number; testId?: string; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value || motionOff()) { setShown(value); return; }
    const t0 = performance.now(), dur = 700;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / dur);
      setShown(Math.round(start + (value - start) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span className={className}>
      <span aria-hidden className="tabular">{shown.toLocaleString("en-US")}</span>
      <span className="sr-only" data-testid={testId}>{value}</span>
    </span>
  );
}
