import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { MlbLiveSource, parseFeed } from "@dp/providers";
import { makeFeed, type DueUp } from "../../../packages/providers/test/fixture";
import { bulkUsers, makeEngine, makeTestPool, pickAs } from "./helpers";

let pool: pg.Pool;
beforeAll(() => { pool = makeTestPool(); });
afterAll(async () => { await pool.end(); });

const FIXTURE_T0 = Date.UTC(2025, 8, 20, 17, 0, 0);
const foxtrot: DueUp = { batter: [6, "Foxtrot Batter"], pitcher: [101, "Relief Pitcher"], team: 20 };

/** The fixture feed as a live game happening now: fresh game id, timestamps moved so AB4's first pitch is 60 s ahead. */
function liveFeed(gamePk: number, opts: Parameters<typeof makeFeed>[0]) {
  const shift = Date.now() + 60_000 - (FIXTURE_T0 + 180_000);
  const json = JSON.stringify(makeFeed(opts)).replace(/"(2025-09-20T17:0\d:\d\d\.\d{3}Z)"/g, (_m, iso: string) => `"${new Date(Date.parse(iso) + shift).toISOString()}"`);
  return parseFeed({ ...JSON.parse(json), gamePk });
}

describe("live game: picks open from the due-up batter", () => {
  it("a fan can pick in the gap between plays; a pitching change re-prices; the first pitch locks it", async () => {
    const engine = makeEngine(pool);
    const [fan] = await bulkUsers(pool, 1);
    const gamePk = 800000 + Math.floor(Math.random() * 99999);
    const polls = [
      liveFeed(gamePk, { status: "live", dueUp: foxtrot }), // AB3 just ended; MLB hasn't created AB4 yet
      liveFeed(gamePk, { status: "live", dueUp: { ...foxtrot, pitcher: [100, "Starter Pitcher"] } }), // pitching change in the break
      liveFeed(gamePk, { status: "live", includeCurrent: true, dueUp: foxtrot }), // AB4 appears with its first pitch
    ];
    const ab4 = async () => (await pool.query(
      `select ab.* from public.at_bats ab join public.games g on g.id = ab.game_id where g.provider_game_id = $1 and ab.at_bat_index = 4`, [String(gamePk)])).rows[0];

    let i = 0;
    let pickResult: { ok: boolean; reason?: string } | undefined;
    let snapshotAtPick: string | undefined;
    const src = new MlbLiveSource(String(gamePk), {
      pollMs: 1, sleep: async () => {},
      fetcher: async () => {
        if (i === 1) {
          // Between poll 1 and 2: the next at-bat is already open, MLB has no entry for it yet.
          const ab = await ab4();
          expect(ab.state).toBe("OPEN");
          snapshotAtPick = ab.current_snapshot_id;
          pickResult = await pickAs(pool, fan!, ab.id, "STRIKEOUT");
        }
        if (i >= polls.length) { src.stop(); return polls.at(-1)!; }
        return polls[i++]!;
      },
    });
    await src.run(async (e) => { await engine.handle(e); });

    expect(pickResult).toMatchObject({ ok: true });
    const ab = await ab4();
    expect(ab.state).toBe("LOCKED"); // first pitch arrived
    expect(ab.current_snapshot_id).not.toBe(snapshotAtPick); // re-priced for the pitching changes
    const pred = (await pool.query(`select status, snapshot_id from public.predictions where user_id = $1`, [fan])).rows[0];
    expect(pred).toMatchObject({ status: "locked", snapshot_id: snapshotAtPick }); // the fan keeps the odds they picked at
    const players = await pool.query(`select provider_id from public.players where id = $1`, [ab.pitcher_id]);
    expect(players.rows[0].provider_id).toBe("101");
  });
});
