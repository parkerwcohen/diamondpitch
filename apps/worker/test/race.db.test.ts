import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEngine } from "../src/engine.js";
import { atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers.js";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

describe("lock race: picks arriving at the same moment as the first pitch", () => {
  it("every accepted pick committed before the lock; every later one is rejected and logged", async () => {
    const g = scriptedGame();
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const users = await bulkUsers(pool, 300);

    const outcomes = ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN"];
    const picks = users.map((u, i) =>
      new Promise((r) => setTimeout(r, i % 50)).then(() => pickAs(pool, u, ab.id, outcomes[i % 5]!)),
    );
    const lock = new Promise((r) => setTimeout(r, 20)).then(() => engine.handle(g.ev("PITCH", 0, 0)));
    const results = await Promise.all(picks);
    await lock;

    const accepted = results.filter((r) => r.ok).length;
    const rejected = results.filter((r) => !r.ok);
    expect(accepted + rejected.length).toBe(300);
    expect(rejected.every((r) => r.reason === "locked")).toBe(true);

    const locked = await atBat(pool, g.pid, 0);
    const preds = await pool.query(`select status, picked_at from public.predictions where at_bat_id = $1`, [ab.id]);
    expect(preds.rowCount).toBe(accepted);
    // No pick is still "open", and none was made after the lock was applied.
    expect(preds.rows.every((p) => p.status === "locked")).toBe(true);
    expect(preds.rows.every((p) => new Date(p.picked_at) <= new Date(locked.locked_at))).toBe(true);
    const rej = await pool.query(`select count(*)::int n from public.prediction_rejections where at_bat_id = $1`, [ab.id]);
    expect(rej.rows[0].n).toBe(rejected.length);
    console.log(`race: ${accepted} accepted before lock, ${rejected.length} rejected after`);
  });

  it("settlement run twice concurrently pays exactly once", async () => {
    const g = scriptedGame();
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const users = await bulkUsers(pool, 50);
    for (const u of users) await pickAs(pool, u, ab.id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    const engine2 = makeEngine(pool); // a second worker instance
    const res = g.ev("AT_BAT_RESULT", 0);
    await Promise.all([engine.handle(res), engine2.handle(res), engine.handle(g.result(0, "single"))]);
    const rows = await pool.query(`select count(*)::int n, count(distinct user_id)::int u from public.point_transactions where prediction_id in (select id from public.predictions where at_bat_id = $1)`, [ab.id]);
    expect(rows.rows[0]).toEqual({ n: 50, u: 50 });
  });
});
