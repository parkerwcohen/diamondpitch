"use client";
/** Home run celebration: a burst of baseballs and a big headline. Decorative only:
 * pointer-events none (never blocks a tap), aria-hidden (the toast announces it), hidden when animations are off. */
export function HomeRunCelebration() {
  const pieces = Array.from({ length: 14 }, (_, i) => {
    const a = (i / 14) * Math.PI * 2;
    return { dx: `${Math.round(Math.cos(a) * 160)}px`, dy: `${Math.round(Math.sin(a) * 220)}px`, delay: `${(i % 4) * 60}ms` };
  });
  return (
    <div aria-hidden className="motion-only pointer-events-none fixed inset-0 z-40 flex items-center justify-center" data-testid="hr-celebration">
      {pieces.map((p, i) => (
        <span key={i} className="anim-burst absolute text-3xl" style={{ ["--dx" as string]: p.dx, ["--dy" as string]: p.dy, animationDelay: p.delay }}>⚾</span>
      ))}
      <span className="anim-hr-text text-5xl font-black tracking-tight text-white drop-shadow-[0_4px_20px_rgba(0,0,0,.8)]">HOME RUN!</span>
    </div>
  );
}
