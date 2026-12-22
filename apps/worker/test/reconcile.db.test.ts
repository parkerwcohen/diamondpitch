import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { reconcile } from "../src/reconcile";
import { atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
beforeAll(() => { pool = makeTestPool(); });
afterAll(async () => { await pool.end(); });

describe("reconciliation job", () => {
  it("passes on clean data, detects drift, repairs stats and never touches the ledger", async () => {
    const engine = makeEngine(pool);
    const [a] = await bulkUsers(pool, 1);
    const g = scriptedGame();
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, a!, ab.id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0));

    const clean = await reconcile(pool);
    expect(clean.statsMismatches.filter((m) => m.userId === a)).toEqual([]);
    expect(clean.predictionMismatches).toEqual([]);

    const ledgerBefore = (await pool.query(`select count(*)::int n, sum(points)::int p from public.point_transactions where user_id = $1`, [a])).rows[0];
    // Simulate a bug that corrupted the cache.
    await pool.query(`update public.user_stats set correct = 0, current_streak = 7, points = points + 50 where user_id = $1`, [a]);
    const dirty = await reconcile(pool);
    const mine = dirty.statsMismatches.find((m) => m.userId === a)!;
    expect(mine.diffs.join(" ")).toMatch(/correct 0 ≠ 1/);
    expect(mine.diffs.join(" ")).toMatch(/currentStreak 7 ≠ 1/);
    expect(mine.diffs.join(" ")).toMatch(/points/);
    expect(dirty.ok).toBe(false);

    const fixed = await reconcile(pool, { repair: true });
    expect(fixed.repaired).toBeGreaterThanOrEqual(1);
    const after = await reconcile(pool);
    expect(after.statsMismatches.filter((m) => m.userId === a)).toEqual([]);
    const ledgerAfter = (await pool.query(`select count(*)::int n, sum(points)::int p from public.point_transactions where user_id = $1`, [a])).rows[0];
    expect(ledgerAfter).toEqual(ledgerBefore);
    const audit = await pool.query(`select count(*)::int n from public.audit_log where action = 'reconcile'`);
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(4);
  });
});
