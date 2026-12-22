import { z } from "zod";
import { ReplaySource } from "@dp/providers";
import { defaultOddsProvider, GameEngine, loadFeedCached, makePool } from "@dp/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DEV ONLY: start a historical replay inside the dev server, using the same worker engine.
 * In production the worker runs as its own service and this route returns 404.
 */
const Body = z.object({
  gamePk: z.string().regex(/^\d{5,7}$/),
  speed: z.number().min(1).max(60).default(10),
  fromAtBat: z.number().int().min(0).max(150).optional(),
  pregameSec: z.number().int().min(0).max(120).default(8),
});

type Registry = { pool?: ReturnType<typeof makePool>; running: Map<string, ReplaySource> };
const g = globalThis as unknown as { __dpReplays?: Registry };
const reg: Registry = (g.__dpReplays ??= { running: new Map() });

export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") return new Response("Not found", { status: 404 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  const { gamePk, speed, fromAtBat, pregameSec } = parsed.data;

  reg.pool ??= makePool();
  const pool = reg.pool;
  const engine = new GameEngine(pool, { odds: defaultOddsProvider() });
  const feed = await loadFeedCached(gamePk);
  const source = new ReplaySource(feed, { speed, runId: Date.now().toString(36), pregameMs: pregameSec * 1000, fromAtBat, maxWaitMs: 15_000 });
  reg.running.set(source.providerGameId, source);

  let resolveInfo!: () => void;
  const infoHandled = new Promise<void>((r) => (resolveInfo = r));
  source
    .run(
      async (e) => { await engine.handle(e); if (e.kind === "GAME_INFO") resolveInfo(); },
      async (h) => { await engine.setFeedHealth(h); },
    )
    .catch((err) => console.error("[replay]", err))
    .finally(() => reg.running.delete(source.providerGameId));

  await infoHandled;
  const r = await pool.query(`select id from public.games where provider = 'replay' and provider_game_id = $1`, [source.providerGameId]);
  return Response.json({ gameId: r.rows[0].id, providerGameId: source.providerGameId });
}

/** DEV ONLY: stop every running replay (tests call this so old games don't pile up and slow new ones). */
export async function DELETE() {
  if (process.env.NODE_ENV === "production") return new Response("Not found", { status: 404 });
  const n = reg.running.size;
  for (const s of reg.running.values()) s.stop();
  reg.running.clear();
  return Response.json({ stopped: n });
}
