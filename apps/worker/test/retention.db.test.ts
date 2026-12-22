import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEngine } from "../src/engine";
import { finalizeCompetitions } from "../src/competitions";
import { asUser, atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

let seq = 0;
async function fans(n: number): Promise<Array<{ id: string; name: string }>> {
  const ids = await bulkUsers(pool, n);
  const tag = Date.now().toString(36).slice(-5);
  const out = ids.map((id) => ({ id, name: `r${tag}${seq++}` }));
  for (const f of out) await pool.query(`update public.profiles set username = $2, display_name = $2 where id = $1`, [f.id, f.name]);
  return out;
}
type R = { ok: boolean; reason?: string; [k: string]: any };
const rpc = async (userId: string, fn: string, args: unknown[] = []) =>
  (await asUser<{ r: R }>(pool, userId, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args))[0]!.r;
const earned = async (u: string) => (await pool.query(`select code from public.user_achievements where user_id = $1 order by code`, [u])).rows.map((r) => r.code);
const noteCount = async (u: string, type: string) => (await pool.query(`select count(*)::int n from public.notifications where user_id = $1 and type = $2`, [u, type])).rows[0].n;
const randDate = () => `${2100 + Math.floor(Math.random() * 800)}-0${1 + Math.floor(Math.random() * 8)}-1${Math.floor(Math.random() * 9)}`;

/**
 * Play the fixture (top 1st: single, strikeout, walk, intentional walk, then an unfinished at-bat)
 * calling picks(atBatIndex) just before each first pitch. Ends with the game final.
 */
async function playGame(picks: Record<string, Array<string | null>>, opts: { date?: string; beforeFinal?: (gameId: string) => Promise<void> } = {}) {
  const g = scriptedGame({ officialDate: opts.date ?? randDate() });
  await engine.handle(g.info);
  await engine.handle(g.status("live"));
  const firstPitchSeen = new Set<number>();
  for (const e of g.all()) {
    if (e.kind === "PITCH" && "atBatIndex" in e && !firstPitchSeen.has(e.atBatIndex)) {
      firstPitchSeen.add(e.atBatIndex);
      const ab = await atBat(pool, g.pid, e.atBatIndex);
      for (const [userId, list] of Object.entries(picks)) {
        const o = list[e.atBatIndex];
        if (o) expect((await pickAs(pool, userId, ab.id, o)).ok, `pick ${o} on ${e.atBatIndex}`).toBe(true);
      }
    }
    if (e.kind === "GAME_STATUS") continue;
    await engine.handle(e);
  }
  const gameId = (await pool.query(`select id from public.games where provider_game_id = $1`, [g.pid])).rows[0].id as string;
  await opts.beforeFinal?.(gameId);
  await engine.handle(g.status("final"));
  return { g, gameId };
}

describe("achievements", () => {
  it("First Call on the first pick; stat badges at settlement; each awarded and announced once", async () => {
    const [a] = await fans(1);
    await playGame({ [a!.id]: ["HIT", "STRIKEOUT", "WALK", "WALK"] });
    const got = await earned(a!.id);
    expect(got).toEqual(expect.arrayContaining(["first_prediction", "first_correct", "perfect_inning"]));
    expect(got).not.toContain("streak_5"); // only 4 in a row
    expect(await noteCount(a!.id, "achievement")).toBe(got.length);
    const feed = await rpc(a!.id, "get_feed", ["friends", null, null, 50]);
    expect(feed.items.filter((i: any) => i.type === "achievement").length).toBe(got.length);

    // Another game with one more correct pick: streak_5 (the stats streak carries across games), no repeats of old badges.
    await playGame({ [a!.id]: ["HIT"] });
    const after = await earned(a!.id);
    expect(after).toContain("streak_5");
    expect(await noteCount(a!.id, "achievement")).toBe(after.length);
  });

  it("thresholds from stats; home run badges; nobody can award themselves", async () => {
    const [a] = await fans(1);
    await pool.query(`insert into public.user_stats (user_id, graded, correct, current_streak, longest_streak) values ($1, 120, 100, 0, 10)`, [a!.id]);
    await pool.query(`select public.check_achievements($1)`, [a!.id]);
    expect(await earned(a!.id)).toEqual(["correct_10", "correct_100", "first_correct", "streak_10", "streak_5"]);
    await pool.query(`select public.check_achievements($1)`, [a!.id]);
    expect(await noteCount(a!.id, "achievement")).toBe(5);

    await expect(asUser(pool, a!.id, `select public.award_achievement($1, 'season_champion')`, [a!.id])).rejects.toThrow(/permission denied/);
    await expect(asUser(pool, a!.id, `insert into public.user_achievements (user_id, code) values ($1, 'season_champion')`, [a!.id])).rejects.toThrow(/permission denied|row-level/);
    await expect(asUser(pool, a!.id, `select public.check_achievements($1)`, [a!.id])).rejects.toThrow(/permission denied/);
  });

  it("badge list: yours, a public fan's, not a private fan's", async () => {
    const [a, pub, priv] = await fans(3);
    await pool.query(`update public.profiles set profile_visibility = 'private' where id = $1`, [priv!.id]);
    await pool.query(`select public.award_achievement($1, 'first_correct')`, [pub!.id]);
    const mine = await rpc(a!.id, "get_achievements", [null]);
    expect(mine.achievements).toHaveLength(16);
    expect(mine.earned).toBe(0);
    const theirs = await rpc(a!.id, "get_achievements", [pub!.name]);
    expect(theirs.earned).toBe(1);
    expect(theirs.achievements[0]).toMatchObject({ code: "first_correct", name: "On the Board" }); // earned first
    expect((await rpc(a!.id, "get_achievements", [priv!.name])).reason).toBe("private");
  });
});

describe("game recaps and awards", () => {
  it("points, misses, best/worst pick, streak, rank, friends, and the awards", async () => {
    const [p, x, y, z] = await fans(4);
    await pool.query(`insert into public.friendships (user_a, user_b) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid))`, [p!.id, y!.id]);
    // p: perfect inning. x: wrong early, right late (comeback). y: right on the leadoff single only. z: right on the strikeout only.
    const { gameId } = await playGame({
      [p!.id]: ["HIT", "STRIKEOUT", "WALK", "WALK"],
      [x!.id]: ["STRIKEOUT", "HIT", "WALK", "WALK"],
      [y!.id]: ["HIT", "HIT", "HIT", "HIT"],
      [z!.id]: ["WALK", "STRIKEOUT", "STRIKEOUT", "STRIKEOUT"],
    }, {
      // Pretend the walks came in the 7th so "after 5 innings" differs from the final (the fixture is one half-inning).
      beforeFinal: async (gid) => { await pool.query(`update public.at_bats set inning = 7 where game_id = $1 and at_bat_index in (2, 3)`, [gid]); },
    });
    const recap = async (u: string) => (await rpc(u, "get_game_recap", [gameId])).recap;

    const rp = await recap(p!.id);
    expect(rp).toMatchObject({ correct: 4, missed: 0, accuracy: 100, longestStreak: 4, rank: 1, players: 4, game: { away: "AWY", home: "HOM" } });
    expect(rp.best).toMatchObject({ outcome: "WALK" });
    expect(rp.worst).toBeNull();
    // perfect_inning was computed on the real (all top-1st) innings before the test moved two at-bats
    expect(rp.awards).toEqual(expect.arrayContaining(["game_champion", "longest_streak", "first_to_100"]));
    expect(rp.awards).not.toContain("highest_accuracy"); // needs 5+ graded picks
    expect(rp.friends).toEqual([expect.objectContaining({ displayName: y!.name })]);

    const rx = await recap(x!.id);
    expect(rx.rank).toBe(2);
    expect(rx.awards).toEqual(expect.arrayContaining(["biggest_comeback", "first_to_100"])); // crossed 100 on the same at-bat as p: a tie
    expect(await earned(x!.id)).toContain("comeback_king");

    const ry = await recap(y!.id);
    expect(ry).toMatchObject({ correct: 1, missed: 3, accuracy: 25 });
    expect(ry.worst).toMatchObject({ outcome: "HIT", actual: expect.any(String) });
    expect(ry.awards).toEqual([]);

    // The results notification points at the recap; recaps are private.
    const n = (await pool.query(`select body, data from public.notifications where user_id = $1 and type = 'game_results'`, [x!.id])).rows[0];
    expect(n.data).toMatchObject({ gameId, recap: true });
    expect(n.body).toMatch(/You won 2 awards!$/);
    expect(await asUser(pool, z!.id, `select * from public.game_recaps where user_id = $1`, [p!.id])).toHaveLength(0);
    expect((await rpc(z!.id, "get_game_recap", [gameId])).recap.correct).toBe(1);
  });

  it("perfect inning on the untouched fixture; a scoring change rebuilds the recap", async () => {
    const [a] = await fans(1);
    const { g, gameId } = await playGame({ [a!.id]: ["HIT", "STRIKEOUT", "WALK", "WALK"] });
    let r = (await rpc(a!.id, "get_game_recap", [gameId])).recap;
    expect(r.perfectInning).toMatchObject({ inning: 1, half: "top", atBats: 4 });
    expect(r.awards).toContain("perfect_inning");
    await engine.handle(g.result(0, "field_error")); // leadoff single becomes an error: void
    r = (await rpc(a!.id, "get_game_recap", [gameId])).recap;
    expect(r).toMatchObject({ correct: 3, voids: 1 }); // the leadoff pick is now void
    expect(r.perfectInning).toMatchObject({ atBats: 3 }); // still perfect over the 3 settled at-bats
    expect(await earned(a!.id)).toContain("perfect_inning"); // badges are never taken back
  });
});

describe("daily challenges", () => {
  it("three a day, stable, and progress matches what happened; completions recorded and announced once", async () => {
    const [a, friend] = await fans(2);
    await pool.query(`insert into public.friendships (user_a, user_b) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid))`, [a!.id, friend!.id]);
    const date = randDate();
    const codes = (await pool.query(`select public.daily_challenge_codes($1, $2::date) c`, [a!.id, date])).rows[0].c as string[];
    expect(codes).toHaveLength(3);
    expect((await pool.query(`select public.daily_challenge_codes($1, $2::date) c`, [a!.id, date])).rows[0].c).toEqual(codes);

    // Two games that day: 5 picks, 4 right in a row, no home run, a friend beaten.
    await playGame({ [a!.id]: ["HIT", "STRIKEOUT", "WALK"], [friend!.id]: ["WALK"] }, { date });
    await playGame({ [a!.id]: ["HIT", "STRIKEOUT"] }, { date });
    const pts = (await pool.query(`select points from public.leaderboard_entries where user_id = $1 and period_type = 'day' and period_start = $2`, [a!.id, date])).rows[0].points;
    const expected: Record<string, number> = { make_5_picks: 5, three_in_a_row: 5, call_hr: 0, earn_100: pts, play_3_games: 2, beat_a_friend: 1 };
    const prog = (await pool.query(`select public.challenge_progress($1, $2::date) p`, [a!.id, date])).rows[0].p as any[];
    expect(prog.map((c) => c.code)).toEqual(codes);
    for (const c of prog) {
      expect(c.progress, c.code).toBe(Math.min(expected[c.code]!, c.target));
      expect(c.done, c.code).toBe(expected[c.code]! >= c.target);
    }
    const done = prog.filter((c) => c.done).map((c) => c.code).sort();
    const recorded = (await pool.query(`select code from public.user_challenges where user_id = $1 and day = $2 order by code`, [a!.id, date])).rows.map((r) => r.code);
    expect(recorded).toEqual(done);
    expect(await noteCount(a!.id, "challenge_complete")).toBe(done.length);
    await pool.query(`select public.refresh_challenges($1, $2::date)`, [a!.id, date]);
    expect(await noteCount(a!.id, "challenge_complete")).toBe(done.length);

    const today = await rpc(a!.id, "get_my_challenges");
    expect(today.challenges).toHaveLength(3);
    expect(today.perfectDays).toBe(0);
    await expect(asUser(pool, a!.id, `insert into public.user_challenges (user_id, day, code) values ($1, current_date, 'call_hr')`, [a!.id])).rejects.toThrow(/permission denied|row-level/);
  });
});

describe("analytics", () => {
  it("totals, filters, best game, by outcome; percentages hidden on small samples", async () => {
    const [a] = await fans(1);
    const date = randDate();
    await playGame({ [a!.id]: ["HIT", "STRIKEOUT", "HIT", "WALK"] }, { date });
    const all = await rpc(a!.id, "my_analytics", [{}]);
    expect(all.summary).toMatchObject({ picks: 4, graded: 4, correct: 3, voids: 0, games: 1, longestStreak: 2, accuracy: null });
    expect(all.summary.points).toBeGreaterThan(0);
    expect(all.summary.avgPerGame).toBe(all.summary.points);
    expect(all.summary.bestGame).toMatchObject({ away: "AWY", home: "HOM", date, points: all.summary.points });
    const hit = all.byOutcome.find((o: any) => o.outcome === "HIT");
    expect(hit).toMatchObject({ picks: 2, correct: 1, accuracy: null });
    expect(all.series).toEqual([expect.objectContaining({ date, graded: 4, correct: 3 })]);
    expect(all.teams).toEqual(["AWY", "HOM"]);

    const walks = await rpc(a!.id, "my_analytics", [{ outcome: "WALK" }]);
    expect(walks.summary).toMatchObject({ picks: 1, correct: 1 });
    expect((await rpc(a!.id, "my_analytics", [{ team: "NYY" }])).summary.picks).toBe(0);
    expect((await rpc(a!.id, "my_analytics", [{ from: "2099-01-01", to: "2099-01-02" }])).summary).toMatchObject({ picks: 0, bestGame: null, avgPerGame: null });
    expect((await rpc(a!.id, "my_analytics", [{ batter: "x".repeat(61) }])).reason).toBe("filter_invalid");
  });
});

describe("monthly competitions and champion badges", () => {
  it("a finished month gets a champion; daily/league titles become badges and feed items", async () => {
    const [a, b] = await fans(2);
    const year = 2100 + Math.floor(Math.random() * 800);
    const date = `${year}-03-10`;
    for (const [u, pts] of [[a!.id, 90], [b!.id, 40]] as const) {
      await pool.query(`insert into public.leaderboard_entries (period_type, period_start, user_id, points, graded, correct)
                        select t, public.period_start(t, $2::date), $1, $3, 3, 1 from unnest(array['day','week','month','season']) t`, [u, date, pts]);
    }
    const l = await rpc(a!.id, "create_league", [`Month ${seq}`, "", "navy"]);
    await rpc(b!.id, "join_league", [(await rpc(a!.id, "get_league", [l.leagueId])).inviteCode]);
    const r = await finalizeCompetitions(pool, { today: `${year}-04-02` });
    const mine = r.finalized.filter((f) => f.periodStart.startsWith(`${year}-03`));
    expect(mine.map((f) => `${f.periodType}:${f.scope}`)).toEqual(expect.arrayContaining(["month:global", "day:global", "week:global", "month:league"]));
    const got = await earned(a!.id);
    expect(got).toEqual(expect.arrayContaining(["daily_champion", "weekly_champion", "league_champion"]));
    expect(got).not.toContain("season_champion"); // the season isn't over
    const month = (await pool.query(
      `select c.period_end::text, r.rank from public.competitions c join public.competition_results r on r.competition_id = c.id
        where c.scope = 'global' and c.period_type = 'month' and c.period_start = $1 and r.user_id = $2`, [`${year}-03-01`, a!.id])).rows[0];
    expect(month).toEqual({ period_end: `${year}-03-31`, rank: 1 });
    const feed = await rpc(b!.id, "get_feed", ["league", l.leagueId, null, 30]);
    expect(feed.items.some((i: any) => i.type === "competition_won" && i.data.label === "Monthly")).toBe(true);
  });
});

describe("share cards", () => {
  it("achievement cards for badges you have; game cards include awards", async () => {
    const [a] = await fans(1);
    const { gameId } = await playGame({ [a!.id]: ["HIT", "STRIKEOUT", "WALK", "WALK"] });
    expect((await rpc(a!.id, "create_share_card", ["achievement", "season_champion"])).reason).toBe("nothing_to_share");
    const c = await rpc(a!.id, "create_share_card", ["achievement", "perfect_inning"]);
    expect((await rpc(a!.id, "get_share_card", [c.id])).data).toMatchObject({ achievement: "Perfect Inning", icon: "💎" });
    const gcard = await rpc(a!.id, "create_share_card", ["game", gameId]);
    expect((await rpc(a!.id, "get_share_card", [gcard.id])).data.awards).toEqual(expect.arrayContaining(["perfect_inning", "game_champion"]));
  });
});
