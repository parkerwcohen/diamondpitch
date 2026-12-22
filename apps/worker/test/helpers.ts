import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { feedToEvents, parseFeed, type GameEvent, type GameInfoEvent } from "@dp/providers";
import { GameEngine } from "../src/engine";
import { LeagueAverageOddsProvider } from "../src/odds-provider";
import { makeFeed } from "../../../packages/providers/test/fixture";

// Well-known local-development defaults printed by `supabase status` (not secrets).
export const SUPABASE_URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
export const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
export const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

export function makeTestPool() {
  return new pg.Pool({ connectionString: DATABASE_URL, max: 20 });
}

export function makeEngine(pool: pg.Pool, lateGraceMs = 1000) {
  return new GameEngine(pool, { odds: new LeagueAverageOddsProvider(), lateGraceMs });
}

/** A signed-in fan, via the real Supabase Auth + PostgREST path (anonymous sign-in). */
export async function newFan(): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInAnonymously();
  if (error || !data.user) throw error ?? new Error("no user");
  return { client, userId: data.user.id };
}

/**
 * A scripted game built from the fixture feed, re-keyed so every test gets a fresh game.
 * Timestamps are re-based onto "now" so lock/late checks use realistic times.
 */
export function scriptedGame(opts: { ab0Result?: string; officialDate?: string } = {}) {
  const runId = randomUUID().slice(0, 8);
  const pid = `replay-999001-${runId}`;
  const feed = parseFeed(makeFeed({ ab0Result: opts.ab0Result }));
  const rekey = <T extends GameEvent>(e: T, tsIso: string): T => ({ ...e, providerGameId: pid, idempotencyKey: `${pid}:${e.idempotencyKey}`, providerTs: tsIso });
  const events = feedToEvents(feed);
  const info: GameInfoEvent = {
    kind: "GAME_INFO", idempotencyKey: `${pid}:info`, providerGameId: pid, providerTs: new Date().toISOString(),
    officialDate: opts.officialDate ?? "2026-12-21", scheduledStart: new Date().toISOString(),
    home: { providerId: "10", abbreviation: "HOM", name: "Home Club" }, away: { providerId: "20", abbreviation: "AWY", name: "Away Club" },
    venue: { providerId: "7", name: "Test Park" }, status: "pregame", detailedStatus: "Pre-Game", sourceGameId: "999001",
  };
  const now = () => new Date().toISOString();
  return {
    pid,
    info,
    /** Find a fixture event and re-key it with a timestamp (default: now). */
    ev(kind: GameEvent["kind"], atBatIndex: number, nth = 0, tsIso = now()): GameEvent {
      const found = events.filter((e) => e.kind === kind && "atBatIndex" in e && e.atBatIndex === atBatIndex)[nth];
      if (!found) throw new Error(`no ${kind} #${nth} for at-bat ${atBatIndex}`);
      return rekey(found, tsIso);
    },
    /** A result event with an arbitrary code (for corrections). */
    result(atBatIndex: number, resultCode: string, tsIso = now()): GameEvent {
      const base = events.find((e) => e.kind === "AT_BAT_RESULT" && e.atBatIndex === atBatIndex)!;
      return { ...rekey(base, tsIso), resultCode, idempotencyKey: `${pid}:${base.idempotencyKey.replace(/result:.*/, `result:${resultCode}`)}` } as GameEvent;
    },
    /** Every fixture event in order, re-keyed (for playing a whole game). */
    all(): GameEvent[] { return events.map((e) => rekey(e, now())); },
    status(status: "live" | "final" | "suspended" | "postponed", tsIso = now()): GameEvent {
      return { kind: "GAME_STATUS", idempotencyKey: `${pid}:status:${status}:${tsIso}`, providerGameId: pid, providerTs: tsIso, status, detailedStatus: status };
    },
  };
}

export async function atBat(pool: pg.Pool, pid: string, index: number) {
  const r = await pool.query(
    `select ab.* from public.at_bats ab join public.games g on g.id = ab.game_id where g.provider_game_id = $1 and ab.at_bat_index = $2`,
    [pid, index],
  );
  return r.rows[0];
}

export async function ledgerFor(pool: pg.Pool, userId: string) {
  const r = await pool.query(`select kind, points from public.point_transactions where user_id = $1 order by id`, [userId]);
  return r.rows as Array<{ kind: string; points: number }>;
}

/** Create many users straight in auth.users (for race/load tests) and return their ids. */
export async function bulkUsers(pool: pg.Pool, n: number): Promise<string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  await pool.query(
    `insert into auth.users (id, instance_id, aud, role, email, is_anonymous, created_at, updated_at)
     select u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u::text || '@load.test', true, now(), now()
       from unnest($1::uuid[]) as u`,
    [ids],
  );
  return ids;
}

/** Call submit_prediction exactly as PostgREST would for a given user (role + JWT claims). */
export async function pickAs(pool: pg.Pool, userId: string, atBatId: string, outcome: string | null) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId, role: "authenticated" })]);
    await c.query("set local role authenticated");
    const r = await c.query(`select public.submit_prediction($1, $2) as res`, [atBatId, outcome]);
    await c.query("commit");
    return r.rows[0].res as { ok: boolean; reason?: string; prediction?: { picked_at: string } };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

/** Run SQL exactly as a signed-in user would through PostgREST (role authenticated + JWT claims). */
export async function asUser<T = Record<string, unknown>>(pool: pg.Pool, userId: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(userId ? { sub: userId, role: "authenticated" } : { role: "anon" })]);
    await c.query(userId ? "set local role authenticated" : "set local role anon");
    const r = await c.query(sql, params);
    await c.query("commit");
    return r.rows as T[];
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
