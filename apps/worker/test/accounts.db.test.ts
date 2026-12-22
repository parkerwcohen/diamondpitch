import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEngine } from "../src/engine";
import { asUser, atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

const stats = async (userId: string) => (await pool.query(`select * from public.user_stats where user_id = $1`, [userId])).rows[0];
const profile = (userId: string, args: Record<string, unknown>) => {
  const keys = Object.keys(args);
  const sql = `select public.update_profile(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  return asUser<{ r: { ok: boolean; reason?: string } }>(pool, userId, sql, Object.values(args)).then((x) => x[0]!.r);
};
let seq = 0;
const uname = (p = "fan") => `${p}_${Date.now().toString(36).slice(-5)}${seq++}`;

async function playAtBat(g: ReturnType<typeof scriptedGame>, index: number, picks: Array<[string, string]>, result?: string) {
  await engine.handle(g.ev("AT_BAT_START", index));
  const ab = await atBat(pool, g.pid, index);
  for (const [user, outcome] of picks) expect((await pickAs(pool, user, ab.id, outcome)).ok).toBe(true);
  await engine.handle(g.ev("PITCH", index, 0));
  await engine.handle(result ? g.result(index, result) : g.ev("AT_BAT_RESULT", index));
  return ab;
}

describe("stats at settlement", () => {
  it("accuracy and streaks update as at-bats settle; a scoring correction rebuilds them", async () => {
    const [a, b] = await bulkUsers(pool, 2);
    const g = scriptedGame();
    await engine.handle(g.info);
    await engine.handle(g.status("live"));

    // AB0 is a single in the fixture: A right (HIT), B wrong.
    const ab0 = await playAtBat(g, 0, [[a!, "HIT"], [b!, "STRIKEOUT"]]);
    expect(await stats(a!)).toMatchObject({ graded: 1, correct: 1, current_streak: 1, longest_streak: 1 });
    expect(await stats(b!)).toMatchObject({ graded: 1, correct: 0, current_streak: 0 });
    const paid = (await stats(a!)).points;
    expect(paid).toBeGreaterThan(0);
    expect((await stats(a!)).by_outcome.HIT).toEqual({ picks: 1, correct: 1 });

    // AB1 is a strikeout: A right again → streak 2.
    await playAtBat(g, 1, [[a!, "STRIKEOUT"]]);
    expect(await stats(a!)).toMatchObject({ graded: 2, correct: 2, current_streak: 2, longest_streak: 2 });

    // The scorer turns AB0's single into an error (VOID): A's first pick no longer counts.
    await engine.handle(g.result(0, "field_error"));
    const s = await stats(a!);
    expect(s).toMatchObject({ graded: 1, correct: 1, voids: 1, current_streak: 1, longest_streak: 1 });
    expect(s.by_outcome.HIT).toEqual({ picks: 0, correct: 0 });
    const ledger = await pool.query(`select coalesce(sum(points),0)::int as p from public.point_transactions where user_id = $1`, [a]);
    expect(s.points).toBe(ledger.rows[0].p); // stats points always equal the ledger
    expect(ab0.id).toBeTruthy();
  });

  it("fans can read only their own stats and can never write them", async () => {
    const [a, b] = await bulkUsers(pool, 2);
    await pool.query(`insert into public.user_stats (user_id, graded, correct) values ($1, 5, 3), ($2, 9, 9)`, [a, b]);
    const mine = await asUser(pool, a!, `select user_id, correct from public.user_stats`);
    expect(mine).toEqual([{ user_id: a, correct: 3 }]);
    await expect(asUser(pool, a!, `update public.user_stats set correct = 999 where user_id = $1`, [a])).rejects.toThrow(/permission denied/);
    await expect(asUser(pool, a!, `insert into public.user_stats (user_id) values ($1)`, [b])).rejects.toThrow(/permission denied/);
    await expect(asUser(pool, a!, `update public.profiles set username = 'hacker' where id = $1`, [a])).rejects.toThrow(/permission denied/);
  });
});

describe("profiles", () => {
  it("validates usernames and display names on the server", async () => {
    const [a, b] = await bulkUsers(pool, 2);
    const name = uname();
    expect(await profile(a!, { p_username: name.toUpperCase(), p_display_name: "  Chipper   Fan  " })).toEqual({ ok: true });
    const row = (await pool.query(`select username, display_name from public.profiles where id = $1`, [a])).rows[0];
    expect(row).toEqual({ username: name, display_name: "Chipper Fan" }); // lower-cased, whitespace collapsed

    expect(await profile(b!, { p_username: name })).toMatchObject({ ok: false, reason: "username_taken" });
    expect(await profile(b!, { p_username: name.toUpperCase() })).toMatchObject({ reason: "username_taken" }); // case-insensitive
    expect(await profile(b!, { p_username: "ab" })).toMatchObject({ reason: "username_invalid" });
    expect(await profile(b!, { p_username: "has space" })).toMatchObject({ reason: "username_invalid" });
    expect(await profile(b!, { p_username: "admin" })).toMatchObject({ reason: "username_reserved" });
    expect(await profile(b!, { p_username: "sh1t_shit" })).toMatchObject({ reason: "inappropriate" });
    expect(await profile(b!, { p_display_name: "x".repeat(31) })).toMatchObject({ reason: "display_name_invalid" });
    expect(await profile(b!, { p_avatar_color: "hotpink" })).toMatchObject({ reason: "color_invalid" });
    expect(await profile(b!, { p_profile_visibility: "everyone" })).toMatchObject({ reason: "visibility_invalid" });
    expect(await profile(b!, { p_favorite_team_id: "00000000-0000-0000-0000-000000000000" })).toMatchObject({ reason: "team_unknown" });
  });

  it("sets and clears a favorite team; partial updates leave other fields alone", async () => {
    const [a] = await bulkUsers(pool, 1);
    const team = (await pool.query(`select id from public.teams limit 1`)).rows[0].id;
    expect(await profile(a!, { p_favorite_team_id: team, p_avatar_color: "red" })).toEqual({ ok: true });
    expect(await profile(a!, { p_display_name: "Only Name" })).toEqual({ ok: true });
    let row = (await pool.query(`select favorite_team_id, avatar_color from public.profiles where id = $1`, [a])).rows[0];
    expect(row).toEqual({ favorite_team_id: team, avatar_color: "red" });
    expect(await profile(a!, { p_clear_favorite_team: true })).toEqual({ ok: true });
    row = (await pool.query(`select favorite_team_id from public.profiles where id = $1`, [a])).rows[0];
    expect(row.favorite_team_id).toBeNull();
  });

  it("is rate limited", async () => {
    const [a] = await bulkUsers(pool, 1);
    const results = [];
    for (let i = 0; i < 12; i++) results.push((await profile(a!, { p_avatar_color: "blue" })).ok);
    expect(results.filter((ok) => ok)).toHaveLength(10);
    expect(await profile(a!, { p_avatar_color: "blue" })).toMatchObject({ reason: "rate_limited" });
  });

  it("privacy: others see name and team, stats only when the profile is public", async () => {
    const [owner, viewer] = await bulkUsers(pool, 2);
    const name = uname("priv");
    await profile(owner!, { p_username: name });
    await pool.query(`insert into public.user_stats (user_id, graded, correct) values ($1, 30, 12)`, [owner]);
    const view = async (who: string) => (await asUser<{ r: Record<string, unknown> }>(pool, who, `select public.get_profile($1) as r`, [name]))[0]!.r;

    const pub = await view(viewer!);
    expect(pub).toMatchObject({ ok: true, username: name, visible: true, isSelf: false });
    expect((pub.stats as { correct: number }).correct).toBe(12);

    await profile(owner!, { p_profile_visibility: "private" });
    const priv = await view(viewer!);
    expect(priv).toMatchObject({ ok: true, username: name, visible: false, stats: null, points: null });
    expect(await view(owner!)).toMatchObject({ visible: true, isSelf: true }); // you always see yourself

    await profile(owner!, { p_profile_visibility: "friends" }); // no friends yet: behaves like private
    expect(await view(viewer!)).toMatchObject({ visible: false });
  });

  it("deleted fans disappear from profiles and lookups", async () => {
    const [a, viewer] = await bulkUsers(pool, 2);
    const name = uname("gone");
    await profile(a!, { p_username: name });
    await pool.query(`select public.anonymize_profile($1)`, [a]);
    const r = await asUser<{ r: { ok: boolean } }>(pool, viewer!, `select public.get_profile($1) as r`, [name]);
    expect(r[0]!.r).toMatchObject({ ok: false, reason: "not_found" });
    const rows = await asUser(pool, viewer!, `select id from public.profiles where id = $1`, [a]);
    expect(rows).toHaveLength(0);
    expect(await profile(a!, { p_username: uname() })).toMatchObject({ reason: "account_deleted" });
    // anonymize/points helpers are not callable by fans
    await expect(asUser(pool, viewer!, `select public.anonymize_profile($1)`, [viewer])).rejects.toThrow(/permission denied/);
    await expect(asUser(pool, viewer!, `select public.points_summary($1, current_date)`, [a])).rejects.toThrow(/permission denied/);
  });
});

describe("points summary", () => {
  it("my_summary totals come from the ledger, by the game's date", async () => {
    const [a] = await bulkUsers(pool, 1);
    const g = scriptedGame({ officialDate: new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }) });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await playAtBat(g, 0, [[a!, "HIT"]]);
    const [row] = await asUser<{ r: { points: Record<string, number>; stats: { correct: number } } }>(pool, a!, `select public.my_summary() as r`);
    const ledger = (await pool.query(`select sum(points)::int p from public.point_transactions where user_id = $1`, [a])).rows[0].p;
    expect(row!.r.points).toMatchObject({ total: ledger, today: ledger, week: ledger, season: ledger, gamesPlayed: 1 });
    expect(row!.r.stats.correct).toBe(1);
    const anon = await asUser<{ r: unknown }>(pool, null, `select 1 as r`);
    expect(anon).toHaveLength(1);
    await expect(asUser(pool, null, `select public.my_summary()`)).rejects.toThrow(/permission denied/);
  });
});
