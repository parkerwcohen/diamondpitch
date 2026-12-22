import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeFromSource, diffStats, statsRowFromDb } from "../src/user-stats";
import { diffLeaderboard } from "../src/leaderboards";
import type pg from "pg";
import { ReplaySource } from "@dp/providers";
import { cacheDir, loadFeedCached } from "../src/feed-cache";
import { bulkUsers, makeEngine, makeTestPool, pickAs } from "./helpers";

// Runs only when the real game has been downloaded (npm run replay -- --game 776258 caches it).
const HAVE = existsSync(join(cacheDir(), "776258.json"));

let pool: pg.Pool;
beforeAll(() => { pool = makeTestPool(); });
afterAll(async () => { await pool.end(); });

describe.skipIf(!HAVE)("full historical game through the replay feed", () => {
  it("every at-bat settles exactly once and the ledger reconciles for every fan", async () => {
    const engine = makeEngine(pool);
    const feed = await loadFeedCached("776258");
    const src = new ReplaySource(feed, { speed: Infinity, runId: `full-${Date.now()}` });
    const users = await bulkUsers(pool, 25);
    const outcomes = ["STRIKEOUT", "WALK", "IN_PLAY_OUT", "HIT", "HOME_RUN"];
    let accepted = 0;

    await src.run(async (e) => {
      await engine.handle(e);
      if (e.kind === "AT_BAT_START") {
        const ab = await pool.query(
          `select ab.id from public.at_bats ab join public.games g on g.id = ab.game_id where g.provider_game_id = $1 and ab.at_bat_index = $2`,
          [src.providerGameId, e.atBatIndex],
        );
        for (const [i, u] of users.entries()) {
          if ((i + e.atBatIndex) % 3 === 0) continue; // not everyone picks every at-bat
          const r = await pickAs(pool, u, ab.rows[0].id, outcomes[(i * 7 + e.atBatIndex) % 5]!);
          if (r.ok) accepted++;
        }
      }
    });

    const game = await pool.query(`select id, status from public.games where provider_game_id = $1`, [src.providerGameId]);
    expect(game.rows[0].status).toBe("final");
    const gid = game.rows[0].id;

    const states = await pool.query(`select state, count(*)::int n from public.at_bats where game_id = $1 group by 1`, [gid]);
    const byState = Object.fromEntries(states.rows.map((r) => [r.state, r.n]));
    expect(Object.keys(byState).sort()).toEqual(["SETTLED", "VOIDED"]);
    expect(byState.SETTLED + byState.VOIDED).toBe(feed.liveData.plays.allPlays.length);

    const settlements = await pool.query(
      `select count(*)::int n, count(distinct at_bat_id)::int d from public.settlements s join public.at_bats ab on ab.id = s.at_bat_id where ab.game_id = $1`, [gid]);
    expect(settlements.rows[0].n).toBe(settlements.rows[0].d); // exactly one each (no corrections in this game)

    const leftovers = await pool.query(`select count(*)::int n from public.predictions where game_id = $1 and status in ('open','locked')`, [gid]);
    expect(leftovers.rows[0].n).toBe(0);
    const preds = await pool.query(`select count(*)::int n from public.predictions where game_id = $1`, [gid]);
    expect(preds.rows[0].n).toBe(accepted);

    // Reconciliation: for every fan, ledger total == sum of points the predictions say they earned.
    const recon = await pool.query(
      `select p.user_id, sum(p.points_awarded)::int as expected,
              coalesce((select sum(t.points) from public.point_transactions t where t.user_id = p.user_id and t.game_id = $1), 0)::int as ledger
         from public.predictions p where p.game_id = $1 group by p.user_id`, [gid]);
    for (const r of recon.rows) expect(r.ledger).toBe(r.expected);

    // Stats maintained incrementally at each settlement == a full rebuild from source, for every fan.
    const c = await pool.connect();
    try {
      const ids = recon.rows.map((r) => r.user_id as string);
      const truth = await computeFromSource(c, ids);
      const stored = await c.query(`select * from public.user_stats where user_id = any($1::uuid[])`, [ids]);
      expect(stored.rowCount).toBe(ids.length);
      for (const row of stored.rows) expect(diffStats(statsRowFromDb(row), truth.get(row.user_id)!)).toEqual([]);
      const best = Math.max(...[...truth.values()].map((t) => t.longestStreak));
      expect(best).toBeGreaterThan(0);
      // Leaderboard rows maintained at each settlement == a rebuild from the ledger.
      const idSet = new Set(ids);
      expect((await diffLeaderboard(c)).filter((m) => idSet.has(m.userId))).toEqual([]);
      const lb = await c.query(`select count(distinct user_id)::int n from public.leaderboard_entries where user_id = any($1::uuid[])`, [ids]);
      expect(lb.rows[0].n).toBe(ids.length);
    } finally {
      c.release();
    }
    const total = recon.rows.reduce((a, r) => a + r.ledger, 0);
    const won = await pool.query(`select count(*)::int n from public.predictions where game_id = $1 and status = 'won'`, [gid]);
    console.log(`full game: ${feed.liveData.plays.allPlays.length} at-bats (${byState.VOIDED} void), ${accepted} picks, ${won.rows[0].n} correct, ${total} points paid`);
  });
});
