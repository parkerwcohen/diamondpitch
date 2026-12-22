import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEngine } from "../src/engine";
import { diffLeaderboard } from "../src/leaderboards";
import { finalizeCompetitions } from "../src/competitions";
import { reconcile } from "../src/reconcile";
import { asUser, atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

let seq = 0;
/** Fans with usernames (u0, u1…) and display names, returned in order. */
async function fans(n: number, prefix = "f"): Promise<Array<{ id: string; name: string }>> {
  const ids = await bulkUsers(pool, n);
  const tag = Date.now().toString(36).slice(-5);
  const out = ids.map((id) => ({ id, name: `${prefix}${tag}${seq++}` }));
  for (const f of out) await pool.query(`update public.profiles set username = $2, display_name = $2 where id = $1`, [f.id, f.name]);
  return out;
}
type R = { ok: boolean; reason?: string; [k: string]: unknown };
const rpc = async (userId: string, fn: string, args: unknown[] = []) =>
  (await asUser<{ r: R }>(pool, userId, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args))[0]!.r;
/** Put points straight into a period (test setup only: the service role, like the worker). */
async function seed(userId: string, date: string, points: number, graded = 0, correct = 0) {
  await pool.query(
    `insert into public.leaderboard_entries (period_type, period_start, user_id, points, graded, correct)
     select t, public.period_start(t, $2::date), $1, $3, $4, $5 from unnest(array['day','week','month','season']) t
     on conflict (period_type, period_start, user_id) do update set points = public.leaderboard_entries.points + excluded.points,
       graded = public.leaderboard_entries.graded + excluded.graded, correct = public.leaderboard_entries.correct + excluded.correct`,
    [userId, date, points, graded, correct],
  );
}
const futureYear = () => 2100 + Math.floor(Math.random() * 800);
type Row = { username: string; rank: number; points: number; accuracy: number | null; movement: number | null; isSelf: boolean };
type Board = R & { rows: Row[]; me: Row | null; total: number };

describe("leaderboards from settlement", () => {
  it("settling an at-bat adds to every period; a scoring correction rebuilds the rows from the ledger", async () => {
    const [a, b] = await fans(2);
    const date = `${futureYear()}-07-04`;
    const g = scriptedGame({ officialDate: date });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, a!.id, ab.id, "HIT");
    await pickAs(pool, b!.id, ab.id, "WALK");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0)); // single: A wins

    const rows = async (u: string) => (await pool.query(`select period_type, points, graded, correct from public.leaderboard_entries where user_id = $1 order by 1`, [u])).rows;
    const won = await rows(a!.id);
    expect(won).toHaveLength(4);
    expect(new Set(won.map((r) => r.period_type))).toEqual(new Set(["day", "week", "month", "season"]));
    expect(won.every((r) => r.points > 0 && r.graded === 1 && r.correct === 1)).toBe(true);
    expect((await rows(b!.id)).every((r) => r.points === 0 && r.graded === 1 && r.correct === 0)).toBe(true);

    await engine.handle(g.result(0, "field_error")); // scorer changes it to an error: VOID
    expect((await rows(a!.id)).every((r) => r.points === 0 && r.graded === 0 && r.correct === 0)).toBe(true);
    const c = await pool.connect();
    try { expect((await diffLeaderboard(c)).filter((m) => m.userId === a!.id || m.userId === b!.id)).toEqual([]); } finally { c.release(); }
  });

  it("the nightly check catches a drifted row and repairs it without touching the ledger", async () => {
    const [a] = await fans(1);
    const date = `${futureYear()}-05-05`;
    const g = scriptedGame({ officialDate: date });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    await pickAs(pool, a!.id, (await atBat(pool, g.pid, 0)).id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0));
    const ledger = (await pool.query(`select count(*)::int n, sum(points)::int p from public.point_transactions where user_id = $1`, [a!.id])).rows[0];
    await pool.query(`update public.leaderboard_entries set points = points + 500 where user_id = $1 and period_type = 'week'`, [a!.id]);
    const dirty = await reconcile(pool);
    expect(dirty.leaderboardMismatches.some((m) => m.userId === a!.id && m.periodType === "week")).toBe(true);
    await reconcile(pool, { repair: true });
    expect((await reconcile(pool)).leaderboardMismatches.filter((m) => m.userId === a!.id)).toEqual([]);
    expect((await pool.query(`select count(*)::int n, sum(points)::int p from public.point_transactions where user_id = $1`, [a!.id])).rows[0]).toEqual(ledger);
  });
});

describe("leaderboard reads", () => {
  it("global: ranks by points with shared ranks for ties, hides accuracy under 20 picks, hides fans who opted out", async () => {
    const [a, b, c, d, hidden] = await fans(5);
    const date = `${futureYear()}-06-10`;
    await seed(a!.id, date, 300, 25, 10);
    await seed(b!.id, date, 200, 5, 3);
    await seed(c!.id, date, 200, 0, 0);
    await seed(d!.id, date, 50);
    await seed(hidden!.id, date, 999);
    await pool.query(`update public.profiles set show_on_leaderboards = false where id = $1`, [hidden!.id]);

    const board = (await rpc(b!.id, "get_leaderboard", ["global", "day", null, date, 50])) as Board;
    expect(board.ok).toBe(true);
    const tied = [b!.name, c!.name].sort(); // equal points: listed by name, same rank
    expect(board.rows.map((r) => [r.username, r.rank, r.points])).toEqual([[a!.name, 1, 300], [tied[0], 2, 200], [tied[1], 2, 200], [d!.name, 4, 50]]);
    expect(board.rows[0]!.accuracy).toBe(0.4); // 10/25
    expect(board.rows.find((r) => r.username === b!.name)!.accuracy).toBeNull(); // only 5 graded
    expect(board.rows.some((r) => r.username === hidden!.name)).toBe(false);
    expect(board.me).toMatchObject({ username: b!.name, rank: 2, isSelf: true });
    expect(board.periodStart).toBe(date);
    const season = (await rpc(b!.id, "get_leaderboard", ["global", "season", null, date, 50])) as Board;
    expect(season.periodStart).toBe(`${date.slice(0, 4)}-01-01`);
    expect(season.periodEnd).toBe(`${date.slice(0, 4)}-12-31`);
  });

  it("friends: only you and your friends, including friends with no points; opted-out friends still show", async () => {
    const [me, f1, f2, stranger] = await fans(4);
    const date = `${futureYear()}-08-01`;
    for (const f of [f1!, f2!]) {
      await rpc(me!.id, "send_friend_request", [f.name]);
      await rpc(f.id, "send_friend_request", [me!.name]); // asking back accepts
    }
    await seed(me!.id, date, 40);
    await seed(f1!.id, date, 90);
    await seed(stranger!.id, date, 500);
    await pool.query(`update public.profiles set show_on_leaderboards = false where id = $1`, [f1!.id]);
    const board = (await rpc(me!.id, "get_leaderboard", ["friends", "week", null, date, 50])) as Board;
    expect(board.rows.map((r) => [r.username, r.points])).toEqual([[f1!.name, 90], [me!.name, 40], [f2!.name, 0]]);
    expect(board.total).toBe(3);
  });

  it("movement arrows compare your rank with your rank before today's points", async () => {
    const [me, rival] = await fans(2);
    await rpc(me!.id, "send_friend_request", [rival!.name]);
    await rpc(rival!.id, "send_friend_request", [me!.name]);
    const today = (await pool.query(`select public.today_et()::text d`)).rows[0].d as string;
    const earlier = (await pool.query(`select (public.period_start('season', public.today_et()) )::text d`)).rows[0].d as string;
    // Before today: rival 100, me 50. Today I score 80: 130 vs 100, so I move up one place.
    if (earlier !== today) {
      await seed(rival!.id, earlier, 100);
      await seed(me!.id, earlier, 50);
    } else {
      await pool.query(`select 1`); // Jan 1: the season period has no "before today"; still check today's move
      await seed(rival!.id, today, 100);
    }
    await seed(me!.id, today, 80);
    const board = (await rpc(me!.id, "get_leaderboard", ["friends", "season", null, null, 50])) as Board;
    const mine = board.rows.find((r) => r.isSelf)!;
    expect(mine.rank).toBe(1);
    if (earlier !== today) {
      expect(mine.movement).toBe(1);
      expect(board.rows.find((r) => !r.isSelf)!.movement).toBe(-1);
    }
    const day = (await rpc(me!.id, "get_leaderboard", ["friends", "day", null, null, 50])) as Board;
    expect(day.rows[0]!.movement).toBeNull(); // no arrows on the daily board
  });

  it("league boards are for members only", async () => {
    const [owner, member, outsider] = await fans(3);
    const created = await rpc(owner!.id, "create_league", ["Test League", "", "green"]);
    await rpc(member!.id, "join_league", [created.inviteCode]);
    const date = `${futureYear()}-04-02`;
    await seed(member!.id, date, 70);
    const board = (await rpc(owner!.id, "get_leaderboard", ["league", "season", created.leagueId, date, 50])) as Board;
    expect(board.rows.map((r) => [r.username, r.points])).toEqual([[member!.name, 70], [owner!.name, 0]]);
    expect(await rpc(outsider!.id, "get_leaderboard", ["league", "season", created.leagueId, date, 50])).toMatchObject({ ok: false, reason: "not_member" });
  });
});

describe("friends", () => {
  it("request, accept, head-to-head, remove", async () => {
    const [a, b] = await fans(2);
    expect(await rpc(a!.id, "send_friend_request", [b!.name])).toMatchObject({ ok: true, status: "pending" });
    expect(await rpc(a!.id, "send_friend_request", [b!.name])).toMatchObject({ ok: true, status: "pending" }); // no duplicate
    const listB = (await rpc(b!.id, "list_friends")) as R & { incoming: Array<{ id: string; username: string }> };
    expect(listB.incoming.map((x) => x.username)).toEqual([a!.name]);
    const note = await pool.query(`select type from public.notifications where user_id = $1`, [b!.id]);
    expect(note.rows.map((r) => r.type)).toContain("friend_request");
    expect(await rpc(a!.id, "get_head_to_head", [b!.name])).toMatchObject({ ok: false, reason: "friends_only" });
    expect(await rpc(b!.id, "respond_friend_request", [listB.incoming[0]!.id, true])).toMatchObject({ ok: true, status: "friends" });

    // Shared at-bats: both pick at-bat 0 (a single). A says HIT (right), B says STRIKEOUT (wrong).
    const g = scriptedGame({ officialDate: `${futureYear()}-09-09` });
    await engine.handle(g.info);
    await engine.handle(g.status("live"));
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, a!.id, ab.id, "HIT");
    await pickAs(pool, b!.id, ab.id, "STRIKEOUT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0));
    const h2h = (await rpc(a!.id, "get_head_to_head", [b!.name])) as R & { atBats: Record<string, number>; games: Record<string, number> };
    expect(h2h.atBats).toMatchObject({ sharedAtBats: 1, onlyMe: 1, onlyThem: 0, bothCorrect: 0, bothWrong: 0, samePick: 0 });
    expect(h2h.games).toEqual({ wins: 1, losses: 0, ties: 0 });
    const fromB = (await rpc(b!.id, "get_head_to_head", [a!.name])) as R & { games: Record<string, number> };
    expect(fromB.games).toEqual({ wins: 0, losses: 1, ties: 0 });

    expect(await rpc(a!.id, "remove_friend", [b!.name])).toMatchObject({ ok: true });
    expect(await rpc(a!.id, "get_head_to_head", [b!.name])).toMatchObject({ ok: false });
  });

  it("friends-only profiles show stats to friends only", async () => {
    const [owner, friend, other] = await fans(3);
    await pool.query(`update public.profiles set profile_visibility = 'friends' where id = $1`, [owner!.id]);
    await rpc(owner!.id, "send_friend_request", [friend!.name]);
    await rpc(friend!.id, "send_friend_request", [owner!.name]);
    expect(await rpc(friend!.id, "get_profile", [owner!.name])).toMatchObject({ visible: true, relationship: "friend" });
    expect(await rpc(other!.id, "get_profile", [owner!.name])).toMatchObject({ visible: false, relationship: "none", stats: null });
  });

  it("search finds fans by username or name, shows the relationship, and is rate limited", async () => {
    const [me, target] = await fans(2, "srch");
    const res = (await rpc(me!.id, "search_users", [target!.name.slice(0, 8)])) as R & { results: Array<{ username: string; relationship: string }> };
    expect(res.results.find((r) => r.username === target!.name)).toMatchObject({ relationship: "none" });
    expect(res.results.some((r) => r.username === me!.name)).toBe(false); // not yourself
    expect(await rpc(me!.id, "search_users", ["%"])).toMatchObject({ ok: true, results: [] }); // too short; wildcards escaped
    let limited = false;
    for (let i = 0; i < 61 && !limited; i++) limited = (await rpc(me!.id, "search_users", ["zz" + i])).reason === "rate_limited";
    expect(limited).toBe(true);
  });

  it("friend requests are rate limited (20 an hour)", async () => {
    const [me] = await fans(1);
    const targets = await fans(21);
    const results = [];
    for (const t of targets) results.push((await rpc(me!.id, "send_friend_request", [t.name])).ok);
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(await rpc(me!.id, "send_friend_request", [(await fans(1))[0]!.name])).toMatchObject({ reason: "rate_limited" });
  });

  it("blocking removes the friendship, cancels requests, hides you from each other, and stops new requests", async () => {
    const [a, b] = await fans(2, "blk");
    await rpc(a!.id, "send_friend_request", [b!.name]);
    await rpc(b!.id, "send_friend_request", [a!.name]);
    expect(await rpc(a!.id, "block_user", [b!.name])).toMatchObject({ ok: true });
    expect((await pool.query(`select public.are_friends($1, $2) as f`, [a!.id, b!.id])).rows[0].f).toBe(false);
    expect(await rpc(b!.id, "send_friend_request", [a!.name])).toMatchObject({ ok: false, reason: "not_found" });
    expect(await rpc(b!.id, "get_profile", [a!.name])).toMatchObject({ ok: false, reason: "not_found" });
    const search = (await rpc(b!.id, "search_users", [a!.name])) as R & { results: unknown[] };
    expect(search.results).toEqual([]);
    expect(await rpc(a!.id, "unblock_user", [b!.name])).toMatchObject({ ok: true });
    expect(await rpc(b!.id, "get_profile", [a!.name])).toMatchObject({ ok: true });
  });

  it("reports go to a moderation queue, validated and rate limited", async () => {
    const [a, b] = await fans(2);
    expect(await rpc(a!.id, "report_user", [b!.name, "harassment", "mean username"])).toMatchObject({ ok: true });
    expect(await rpc(a!.id, "report_user", [b!.name, "made_up", null])).toMatchObject({ reason: "reason_invalid" });
    expect(await rpc(a!.id, "report_user", [b!.name, "other", "x".repeat(501)])).toMatchObject({ reason: "details_too_long" });
    const q = await pool.query(`select reason, status from public.user_reports where reporter = $1`, [a!.id]);
    expect(q.rows).toEqual([{ reason: "harassment", status: "open" }]);
    for (let i = 0; i < 9; i++) await rpc(a!.id, "report_user", [b!.name, "spam", null]);
    expect(await rpc(a!.id, "report_user", [b!.name, "spam", null])).toMatchObject({ reason: "rate_limited" });
  });
});

describe("leagues", () => {
  it("create, join by code, roles and permissions, rotate code, leave, delete", async () => {
    const [owner, admin, member, other] = await fans(4, "lg");
    expect(await rpc(owner!.id, "create_league", ["ab", "", "navy"])).toMatchObject({ reason: "name_invalid" });
    expect(await rpc(owner!.id, "create_league", ["Shit League", "", "navy"])).toMatchObject({ reason: "inappropriate" });
    const made = await rpc(owner!.id, "create_league", ["  Braves   Country ", "Friday crew", "red"]);
    expect(made).toMatchObject({ ok: true });
    const id = made.leagueId as string;
    expect(String(made.inviteCode)).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);

    expect(await rpc(admin!.id, "league_preview", [String(made.inviteCode).toLowerCase()])).toMatchObject({ ok: true, name: "Braves Country", members: 1, isMember: false });
    expect(await rpc(admin!.id, "join_league", [made.inviteCode])).toMatchObject({ ok: true, status: "joined" });
    expect(await rpc(admin!.id, "join_league", [made.inviteCode])).toMatchObject({ ok: true, status: "already_member" });
    await rpc(member!.id, "join_league", [made.inviteCode]);

    expect(await rpc(admin!.id, "set_league_role", [id, member!.name, "admin"])).toMatchObject({ reason: "forbidden" }); // only the owner
    expect(await rpc(owner!.id, "set_league_role", [id, admin!.name, "admin"])).toMatchObject({ ok: true });
    expect(await rpc(admin!.id, "update_league", [id, null, "New description", null])).toMatchObject({ ok: true });
    expect(await rpc(member!.id, "update_league", [id, "Hacked", null, null])).toMatchObject({ reason: "forbidden" });
    expect(await rpc(member!.id, "remove_league_member", [id, admin!.name])).toMatchObject({ reason: "forbidden" });
    expect(await rpc(admin!.id, "remove_league_member", [id, owner!.name])).toMatchObject({ reason: "forbidden" });

    const league = (await rpc(member!.id, "get_league", [id])) as R & { members: Array<{ username: string; role: string }>; myRole: string; description: string };
    expect(league.myRole).toBe("member");
    expect(league.description).toBe("New description");
    expect(league.members.map((m) => m.role)).toEqual(["owner", "admin", "member"]);
    expect(await rpc(other!.id, "get_league", [id])).toMatchObject({ ok: false, reason: "not_member" });

    const rotated = await rpc(admin!.id, "rotate_league_code", [id]);
    expect(rotated.inviteCode).not.toBe(made.inviteCode);
    expect(await rpc(other!.id, "join_league", [made.inviteCode])).toMatchObject({ reason: "not_found" }); // old code is dead
    expect(await rpc(other!.id, "join_league", [rotated.inviteCode])).toMatchObject({ ok: true });

    expect(await rpc(admin!.id, "remove_league_member", [id, other!.name])).toMatchObject({ ok: true });
    expect(await rpc(owner!.id, "leave_league", [id])).toMatchObject({ reason: "owner_must_transfer" });
    expect(await rpc(owner!.id, "set_league_role", [id, admin!.name, "owner"])).toMatchObject({ ok: true });
    expect(await rpc(owner!.id, "leave_league", [id])).toMatchObject({ ok: true }); // now just an admin
    expect(await rpc(member!.id, "delete_league", [id])).toMatchObject({ reason: "forbidden" });
    expect(await rpc(admin!.id, "delete_league", [id])).toMatchObject({ ok: true });
    expect(await rpc(member!.id, "get_league", [id])).toMatchObject({ ok: false });
    const mine = (await rpc(member!.id, "my_leagues")) as R & { leagues: unknown[] };
    expect(mine.leagues).toEqual([]);
  });

  it("full leagues refuse new members; join attempts are rate limited", async () => {
    const [owner, a, b] = await fans(3);
    const made = await rpc(owner!.id, "create_league", ["Tiny League", "", "gold"]);
    await pool.query(`update public.leagues set member_limit = 2 where id = $1`, [made.leagueId]);
    expect(await rpc(a!.id, "join_league", [made.inviteCode])).toMatchObject({ ok: true });
    expect(await rpc(b!.id, "join_league", [made.inviteCode])).toMatchObject({ reason: "league_full" });
    let limited = false;
    for (let i = 0; i < 31 && !limited; i++) limited = (await rpc(b!.id, "join_league", ["NOPE" + i])).reason === "rate_limited";
    expect(limited).toBe(true);
  });
});

describe("competitions", () => {
  it("freezes daily/weekly winners once the period's games are final; global and per league; idempotent", async () => {
    const year = futureYear();
    const day = `${year}-06-12`;
    const [a, b, c, optOut] = await fans(4, "cmp");
    const league = await rpc(a!.id, "create_league", ["Comp League", "", "blue"]);
    await rpc(b!.id, "join_league", [league.inviteCode]);
    await rpc(optOut!.id, "join_league", [league.inviteCode]);
    await pool.query(`update public.profiles set show_on_leaderboards = false where id = $1`, [optOut!.id]);
    await seed(a!.id, day, 120, 10, 4);
    await seed(b!.id, day, 120, 10, 5);
    await seed(c!.id, day, 60, 10, 2);
    await seed(optOut!.id, day, 500, 10, 9);

    // A game that day isn't finished yet: nothing is frozen.
    const g = scriptedGame({ officialDate: day });
    await engine.handle(g.info);
    const before = await finalizeCompetitions(pool, { today: `${year}-06-20` });
    expect(before.waiting).toContain(`day ${day}`);
    expect(before.finalized.some((f) => f.periodStart === day)).toBe(false);

    await engine.handle(g.status("final"));
    const after = await finalizeCompetitions(pool, { today: `${year}-06-20` });
    const mineDay = after.finalized.filter((f) => f.periodStart === day && f.periodType === "day");
    expect(mineDay.map((f) => f.scope).sort()).toEqual(["global", "league"]);

    const results = async (scope: string) => (await pool.query(
      `select p.username, r.rank, r.points from public.competition_results r
         join public.competitions c on c.id = r.competition_id join public.profiles p on p.id = r.user_id
        where c.scope = $1 and c.period_type = 'day' and c.period_start = $2 and ($1 = 'global' or c.league_id = $3)
          and r.user_id = any($4::uuid[]) order by r.rank, p.username`,
      [scope, day, league.leagueId, [a!.id, b!.id, c!.id, optOut!.id]])).rows;
    expect(await results("global")).toEqual([
      { username: a!.name, rank: 1, points: 120 }, { username: b!.name, rank: 1, points: 120 }, { username: c!.name, rank: 3, points: 60 },
    ]); // ties share first; the fan who opted out isn't in the global results
    expect(await results("league")).toEqual([
      { username: optOut!.name, rank: 1, points: 500 }, { username: a!.name, rank: 2, points: 120 }, { username: b!.name, rank: 2, points: 120 },
    ]); // ...but is in their league's

    const wins = await pool.query(`select count(*)::int n from public.notifications where type = 'competition_won' and user_id = any($1::uuid[])`, [[a!.id, b!.id]]);
    expect(wins.rows[0].n).toBeGreaterThanOrEqual(2);
    // Its week is over too (the 20th is at least 5 days after that week's Sunday).
    const week = (await pool.query(`select public.period_start('week', $1::date)::text d`, [day])).rows[0].d;
    expect(after.finalized.some((f) => f.periodType === "week" && f.periodStart === week)).toBe(true);

    const again = await finalizeCompetitions(pool, { today: `${year}-06-20` });
    expect(again.finalized.some((f) => f.periodStart === day)).toBe(false);
    expect((await results("global")).length).toBe(3);

    // The league's own list (the global list shows only the newest, and other tests add later years to the shared test database).
    const list = (await rpc(a!.id, "list_competitions", ["league", league.leagueId, 50])) as R & { competitions: Array<{ periodStart: string; periodType: string; myRank: number; winners: Array<{ username: string }> }> };
    const item = list.competitions.find((x) => x.periodStart === day && x.periodType === "day")!;
    expect(item.myRank).toBe(2);
    expect(item.winners.map((w) => w.username)).toEqual([optOut!.name]);
    expect(await rpc(c!.id, "list_competitions", ["league", league.leagueId, 10])).toMatchObject({ ok: false, reason: "not_member" });
  });
});

describe("permissions", () => {
  it("fans can't write leaderboards, friendships, leagues or competitions, or read other fans' rows", async () => {
    const [a, b] = await fans(2);
    const denied = [
      [`insert into public.leaderboard_entries (period_type, period_start, user_id, points) values ('day', current_date, $1, 1000)`, [a!.id]],
      [`update public.leaderboard_entries set points = 1000 where user_id = $1`, [a!.id]],
      [`insert into public.friendships (user_a, user_b) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid))`, [a!.id, b!.id]],
      [`insert into public.friend_requests (from_user, to_user, status) values ($2, $1, 'accepted')`, [a!.id, b!.id]],
      [`insert into public.league_members (league_id, user_id, role) select id, $1, 'owner' from public.leagues limit 1`, [a!.id]],
      [`update public.leagues set owner_id = $1`, [a!.id]],
      [`insert into public.competition_results (competition_id, user_id, rank, points, graded, correct) select id, $1, 1, 9999, 0, 0 from public.competitions limit 1`, [a!.id]],
      [`delete from public.blocks where blocked = $1`, [a!.id]],
      [`select public.leaderboard_rebuild(array[$1::uuid], array[current_date])`, [a!.id]],
      [`select public.hit_rate_limit($1, 'prediction', 1000000, interval '1 second')`, [a!.id]],
    ] as const;
    for (const [sql, params] of denied) await expect(asUser(pool, a!.id, sql, [...params]), sql).rejects.toThrow(/permission denied/);

    await rpc(a!.id, "send_friend_request", [b!.name]);
    const [x] = await fans(1);
    expect(await asUser(pool, x!.id, `select * from public.friend_requests where from_user = $1`, [a!.id])).toEqual([]); // not theirs
    expect(await asUser(pool, x!.id, `select * from public.leagues`)).toEqual([]);
    expect(await asUser(pool, x!.id, `select * from public.leaderboard_source limit 1`).catch((e: Error) => e.message)).toMatch(/permission denied/);
    await expect(asUser(pool, null, `select public.get_leaderboard('global', 'day')`)).rejects.toThrow(/permission denied/);
  });
});
