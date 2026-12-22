import { OUTCOMES, OUTCOME_LABELS, PA_CLASSES, type PaClass } from "@dp/baseball";
import type { BacktestMetrics, CriterionResult } from "@dp/odds";

const LABEL: Record<PaClass, string> = { ...OUTCOME_LABELS, VOID: "Void" };
const pct = (x: number, d = 2) => `${(x * 100).toFixed(d)}%`;

/** Calibration small multiples: predicted (x) vs observed (y), 10 equal-count bins per class. */
export function calibrationSvg(m: BacktestMetrics): string {
  const W = 1010, H = 660, cols = 3, rows = 2;
  const pw = 250, ph = 210, padL = 70, padT = 60, gapX = 70, gapY = 90;
  const ink = "#191919", ink2 = "#666666", grid = "#e6e6e6", series = "#257de0";
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui, -apple-system, Segoe UI, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
    `<text x="${padL}" y="28" font-size="16" font-weight="600" fill="${ink}">Calibration by outcome: model ${m.model}, ${m.n.toLocaleString("en-US")} plate appearances</text>`,
    `<text x="${padL}" y="46" font-size="12" fill="${ink2}">Each dot is one tenth of PAs, sorted by predicted chance. Dashed line = perfect calibration. Axes differ per panel.</text>`,
  ];
  PA_CLASSES.forEach((c, i) => {
    const bins = m.perClass[c].bins;
    const x0 = padL + (i % cols) * (pw + gapX);
    const y0 = padT + 20 + Math.floor(i / cols) * (ph + gapY);
    const hi = Math.max(...bins.flatMap((b) => [b.meanPredicted, b.observed])) * 1.1;
    const lo = Math.max(0, Math.min(...bins.flatMap((b) => [b.meanPredicted, b.observed])) * 0.9);
    const sx = (v: number) => x0 + ((v - lo) / (hi - lo)) * pw;
    const sy = (v: number) => y0 + ph - ((v - lo) / (hi - lo)) * ph;
    out.push(`<text x="${x0}" y="${y0 - 10}" font-size="13" font-weight="600" fill="${ink}">${LABEL[c]}</text>`);
    out.push(`<text x="${x0 + pw}" y="${y0 - 10}" font-size="11" fill="${ink2}" text-anchor="end">ECE ${pct(m.perClass[c].ece)}</text>`);
    for (let t = 0; t <= 4; t++) {
      const v = lo + ((hi - lo) * t) / 4;
      out.push(`<line x1="${x0}" x2="${x0 + pw}" y1="${sy(v)}" y2="${sy(v)}" stroke="${grid}" stroke-width="1"/>`);
      out.push(`<text x="${x0 - 6}" y="${sy(v) + 4}" font-size="10" fill="${ink2}" text-anchor="end">${pct(v, 1)}</text>`);
      out.push(`<text x="${sx(v)}" y="${y0 + ph + 16}" font-size="10" fill="${ink2}" text-anchor="middle">${pct(v, 1)}</text>`);
    }
    out.push(`<line x1="${sx(lo)}" y1="${sy(lo)}" x2="${sx(hi)}" y2="${sy(hi)}" stroke="${ink2}" stroke-width="1.5" stroke-dasharray="4 4"/>`);
    const pts = bins.map((b) => `${sx(b.meanPredicted).toFixed(1)},${sy(b.observed).toFixed(1)}`).join(" ");
    out.push(`<polyline points="${pts}" fill="none" stroke="${series}" stroke-width="2" stroke-linejoin="round"/>`);
    for (const b of bins) out.push(`<circle cx="${sx(b.meanPredicted).toFixed(1)}" cy="${sy(b.observed).toFixed(1)}" r="4" fill="${series}" stroke="#ffffff" stroke-width="2"/>`);
    out.push(`<text x="${x0 + pw / 2}" y="${y0 + ph + 34}" font-size="11" fill="${ink2}" text-anchor="middle">predicted</text>`);
    out.push(`<text transform="translate(${x0 - 50} ${y0 + ph / 2}) rotate(-90)" font-size="11" fill="${ink2}" text-anchor="middle">observed</text>`);
  });
  out.push("</svg>");
  return out.join("\n");
}

export interface ReportInput {
  season: number;
  tunedOn: string;
  params: unknown;
  model: BacktestMetrics;
  baseline: BacktestMetrics;
  criteria: CriterionResult[];
  svgFile: string;
  generatedAt: string;
}

export function markdownReport(r: ReportInput): string {
  const { model: m, baseline: b } = r;
  const passed = r.criteria.every((c) => c.pass);
  const L: string[] = [];
  L.push(`# Backtest: model ${m.model}, ${r.season} regular season`);
  L.push("");
  L.push(`Generated ${r.generatedAt} by \`npm run backtest -- --season ${r.season} --model ${m.model}\`.`);
  L.push("");
  L.push(`**Result: ${passed ? "PASS — validated" : "FAIL — stays labelled unvalidated"}**`);
  L.push("");
  L.push(`- Test season: ${r.season}, ${m.n.toLocaleString("en-US")} plate appearances (${m.nNonVoid.toLocaleString("en-US")} not void), replayed one game date at a time. Each PA only sees PAs from earlier dates plus the prior season.`);
  L.push(`- Parameters tuned on: ${r.tunedOn}. The test season was not used for tuning.`);
  L.push(`- Baseline: one fixed league-average line (prior season rates) for every PA.`);
  L.push("");
  L.push("## Pass criteria (fixed before the test run)");
  L.push("");
  L.push("| Criterion | Result | Detail |");
  L.push("|---|---|---|");
  for (const c of r.criteria) L.push(`| ${c.description} | ${c.pass ? "pass" : "FAIL"} | ${c.detail} |`);
  L.push("");
  L.push("## Overall scores (lower is better)");
  L.push("");
  L.push(`| | ${m.model} | baseline | change |`);
  L.push("|---|---|---|---|");
  L.push(`| Log loss | ${m.logLoss.toFixed(5)} | ${b.logLoss.toFixed(5)} | ${(((m.logLoss - b.logLoss) / b.logLoss) * 100).toFixed(2)}% |`);
  L.push(`| Brier (6-class) | ${m.brier.toFixed(5)} | ${b.brier.toFixed(5)} | ${(((m.brier - b.brier) / b.brier) * 100).toFixed(2)}% |`);
  L.push("");
  L.push("## Per outcome");
  L.push("");
  L.push(`| Outcome | Predicted | Actual | Brier ${m.model} | Brier baseline | ECE |`);
  L.push("|---|---|---|---|---|---|");
  for (const c of PA_CLASSES) {
    const x = m.perClass[c];
    L.push(`| ${LABEL[c]} | ${pct(x.meanPredicted)} | ${pct(x.observed)} | ${x.brier.toFixed(5)} | ${b.perClass[c].brier.toFixed(5)} | ${pct(x.ece)} |`);
  }
  L.push("");
  L.push("## Points: expected vs actual per counted pick (target 9.00)");
  L.push("");
  L.push("If a fan picked the same outcome on every non-void PA all season, this is the average points they would earn per pick.");
  L.push("");
  L.push(`| Outcome | Model expected | Actual ${m.model} | Actual baseline | Multiplier capped |`);
  L.push("|---|---|---|---|---|");
  for (const o of OUTCOMES) {
    L.push(`| ${OUTCOME_LABELS[o]} | ${m.ev[o].expected.toFixed(2)} | ${m.ev[o].actual.toFixed(2)} | ${b.ev[o].actual.toFixed(2)} | ${pct(m.ev[o].clampedShare, 1)} |`);
  }
  L.push("");
  L.push("## Calibration");
  L.push("");
  L.push(`![Calibration by outcome](${r.svgFile})`);
  L.push("");
  for (const c of PA_CLASSES) {
    L.push(`<details><summary>${LABEL[c]}: bins</summary>`);
    L.push("");
    L.push("| Bin | PAs | Mean predicted | Observed |");
    L.push("|---|---|---|---|");
    m.perClass[c].bins.forEach((bin, i) => L.push(`| ${i + 1} | ${bin.n} | ${pct(bin.meanPredicted)} | ${pct(bin.observed)} |`));
    L.push("");
    L.push("</details>");
    L.push("");
  }
  L.push("## Parameters");
  L.push("");
  L.push("```json");
  L.push(JSON.stringify(r.params, null, 2));
  L.push("```");
  L.push("");
  L.push("Data: Baseball Savant (MLB Advanced Media) play-by-play, used for personal, non-commercial research. Only aggregate results are in this repo.");
  return L.join("\n") + "\n";
}
