import { z } from "zod";

/** Game-time weather as MLB reports it at first pitch (known before the first PA). */
export interface GameWeather {
  tempF: number | null;
  windMph: number | null;
  /** +1 blowing out to the outfield, -1 blowing in, 0 across / calm / unknown */
  windOut: number;
  /** dome or closed roof: weather does not apply */
  indoor: boolean;
  condition: string;
  windText: string;
}

export const zWeather = z.object({ condition: z.string().optional(), temp: z.string().optional(), wind: z.string().optional() });

export function parseWeather(w: z.infer<typeof zWeather> | undefined | null): GameWeather | null {
  if (!w) return null;
  const condition = w.condition ?? "";
  const windText = w.wind ?? "";
  const temp = Number(w.temp);
  const mph = Number(/^(\d+)\s*mph/i.exec(windText)?.[1]);
  const dir = windText.toLowerCase();
  const windOut = dir.includes("out to") ? 1 : dir.includes("in from") ? -1 : 0;
  const indoor = /dome|roof closed/i.test(condition);
  return {
    tempF: Number.isFinite(temp) && w.temp !== "" ? temp : null,
    windMph: Number.isFinite(mph) ? mph : null,
    windOut,
    indoor,
    condition,
    windText,
  };
}
