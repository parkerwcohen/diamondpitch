import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEngine } from "../src/engine.js";
import { atBat, makeEngine, makeTestPool, newFan, scriptedGame, SUPABASE_ANON_KEY, SUPABASE_URL } from "./helpers.js";

let pool: pg.Pool;
let engine: GameEngine;
let abId: string;
let gameId: string;
let snapshotId: string;
let fanA: Awaited<ReturnType<typeof newFan>>;
let fanB: Awaited<ReturnType<typeof newFan>>;

beforeAll(async () => {
  pool = makeTestPool();
  engine = makeEngine(pool);
  const g = scriptedGame();
  await engine.handle(g.info);
  await engine.handle(g.status("live"));
  await engine.handle(g.ev("AT_BAT_START", 0));
  const ab = await atBat(pool, g.pid, 0);
  abId = ab.id; gameId = ab.game_id; snapshotId = ab.current_snapshot_id;
  fanA = await newFan();
  fanB = await newFan();
  await fanA.client.rpc("submit_prediction", { p_at_bat_id: abId, p_outcome: "HIT" });
  await fanB.client.rpc("submit_prediction", { p_at_bat_id: abId, p_outcome: "WALK" });
  await engine.handle(g.ev("PITCH", 0, 0));
  await engine.handle(g.ev("AT_BAT_RESULT", 0)); // single: fanA wins points
});
afterAll(async () => { await pool.end(); });

describe("Row Level Security: a normal signed-in user", () => {
  it("can read public game data", async () => {
    const { data, error } = await fanA.client.from("games").select("id").eq("id", gameId);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    const odds = await fanA.client.from("odds_snapshots").select("points").eq("id", snapshotId);
    expect(odds.data).toHaveLength(1);
  });

  it("sees only their own predictions and points", async () => {
    const mine = await fanA.client.from("predictions").select("user_id");
    expect(mine.data!.every((r) => r.user_id === fanA.userId)).toBe(true);
    const theirs = await fanA.client.from("predictions").select("id").eq("user_id", fanB.userId);
    expect(theirs.data).toEqual([]);
    const pts = await fanB.client.from("point_transactions").select("user_id, points");
    expect(pts.data!.every((r) => r.user_id === fanB.userId)).toBe(true);
  });

  const forbidden: Array<[string, (c: typeof fanA.client) => PromiseLike<{ error: unknown; data: unknown }>]> = [
    ["award themselves points", (c) => c.from("point_transactions").insert({ user_id: fanA.userId, prediction_id: abId, settlement_id: abId, game_id: gameId, kind: "award", points: 1000 })],
    ["insert a prediction directly (bypassing lock checks)", (c) => c.from("predictions").insert({ user_id: fanA.userId, at_bat_id: abId, game_id: gameId, outcome: "HIT", snapshot_id: snapshotId, points_if_correct: 9999 })],
    ["change a locked/settled prediction", (c) => c.from("predictions").update({ outcome: "HOME_RUN", points_awarded: 9999 }).eq("user_id", fanA.userId).select()],
    ["delete their prediction history", (c) => c.from("predictions").delete().eq("user_id", fanA.userId).select()],
    ["write a settlement", (c) => c.from("settlements").insert({ at_bat_id: abId, version: 99, kind: "settle", outcome: "HIT" })],
    ["change an at-bat's result", (c) => c.from("at_bats").update({ outcome: "HOME_RUN", state: "OPEN" }).eq("id", abId).select()],
    ["change odds", (c) => c.from("odds_snapshots").insert({ at_bat_id: abId, probabilities: {}, void_probability: 0, multipliers: {}, points: {}, inputs: {}, inputs_hash: "x", model_version_id: abId, config_version_id: abId })],
    ["change the game score", (c) => c.from("games").update({ home_score: 99 }).eq("id", gameId).select()],
    ["change the odds config", (c) => c.from("odds_config_versions").update({ reward_factor: 1 }).neq("version", "").select()],
    ["read the raw event log", (c) => c.from("game_events").select("id").limit(1)],
    ["read other users' rejected attempts", (c) => c.from("prediction_rejections").select("id").limit(1)],
  ];

  it.each(forbidden)("cannot %s", async (_label, attempt) => {
    const { error, data } = await attempt(fanA.client);
    // Either an explicit permission error, or (for reads/updates filtered by RLS) zero rows touched.
    const touched = Array.isArray(data) ? data.length : 0;
    expect(Boolean(error) || touched === 0).toBe(true);
  });

  it("nothing above actually changed", async () => {
    const r = await pool.query(`select outcome, state from public.at_bats where id = $1`, [abId]);
    expect(r.rows[0]).toEqual({ outcome: "HIT", state: "SETTLED" });
    const p = await pool.query(`select outcome, points_awarded from public.predictions where user_id = $1`, [fanA.userId]);
    expect(p.rows[0].outcome).toBe("HIT");
    const pts = await pool.query(`select coalesce(sum(points),0)::int s from public.point_transactions where user_id = $1`, [fanA.userId]);
    expect(pts.rows[0].s).toBe(p.rows[0].points_awarded);
    const g = await pool.query(`select home_score from public.games where id = $1`, [gameId]);
    expect(g.rows[0].home_score).toBe(0);
  });

  it("signed-out visitors cannot submit picks", async () => {
    const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await anon.rpc("submit_prediction", { p_at_bat_id: abId, p_outcome: "HIT" });
    expect(error || (data as { ok: boolean }).ok === false).toBeTruthy();
  });

  it("rate limit: more than 20 picks in 10 seconds are rejected", async () => {
    const g = scriptedGame();
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const spammer = await newFan();
    const results = [];
    for (let i = 0; i < 25; i++) {
      const { data } = await spammer.client.rpc("submit_prediction", { p_at_bat_id: ab.id, p_outcome: i % 2 ? "HIT" : "WALK" });
      results.push(data as { ok: boolean; reason?: string });
    }
    expect(results.filter((r) => r.ok)).toHaveLength(20);
    expect(results.slice(20).every((r) => r.reason === "rate_limited")).toBe(true);
  });
});
