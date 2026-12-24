import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { GameEvent, GameEventSource, ScheduledGame } from "@dp/providers";
import type { GameEngine } from "../src/engine";
import { grantAdmin, processAdminCommands } from "../src/admin";
import { reconcile } from "../src/reconcile";
import { gamesToFollow, LEAD_MS, Supervisor } from "../src/serve";
import { asUser, atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

let seq = 0;
async function fans(n: number) {
  const ids = await bulkUsers(pool, n);
  const tag = Date.now().toString(36).slice(-5);
  const out = ids.map((id) => ({ id, name: `a${tag}${seq++}` }));
  for (const f of out) await pool.query(`update public.profiles set username = $2, display_name = $2 where id = $1`, [f.id, f.name]);
  return out;
}
type R = { ok: boolean; reason?: string; [k: string]: any };
const rpc = async (userId: string, fn: string, args: unknown[] = []) =>
  (await asUser<{ r: R }>(pool, userId, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args))[0]!.r;
const q = (sql: string, p: unknown[] = []) => pool.query(sql, p).then((r) => r.rows);

describe("permissions audit (guards every future migration)", () => {
  it("every table has row-level security and clients have no write grants", async () => {
    expect(await q(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and relkind in ('r','p') and not relrowsecurity`)).toEqual([]);
    expect(await q(`select table_name, grantee, privilege_type from information_schema.role_table_grants
                     where table_schema = 'public' and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')`)).toEqual([]);
  });

  it("every security-definer function pins its search path", async () => {
    expect(await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and prosecdef
                      and not exists (select 1 from unnest(coalesce(proconfig, '{}')) c where c like 'search_path=%')`)).toEqual([]);
  });

  it("clients can call only the reviewed functions", async () => {
    const callable = async (role: string) => (await q(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and prosecdef and has_function_privilege($1, p.oid, 'execute') order by 1`, [role],
    )).map((r) => r.proname);
    // Signed-out visitors: only the public share-card page.
    expect(await callable("anon")).toEqual(["get_share_card"]);
    const signedIn = await callable("authenticated");
    // Internal helpers that would let a fan award, settle or notify must never be callable.
    for (const f of ["award_achievement", "check_achievements", "refresh_challenges", "notify", "add_activity", "build_game_recaps", "admin_role", "admin_log",
      "anonymize_profile", "on_game_final", "hit_rate_limit", "challenge_progress"]) expect(signedIn, f).not.toContain(f);
    expect(signedIn).toEqual(expect.arrayContaining(["submit_prediction", "admin_overview", "get_my_admin_role"]));
    expect(signedIn.length).toBe(69); // update deliberately when adding a reviewed client function
  });

  it("another fan's profile row can't be read directly (privacy goes through checked functions)", async () => {
    const [a, b] = await fans(2);
    expect(await asUser(pool, a!.id, `select id from public.profiles where id = $1`, [b!.id])).toEqual([]);
    expect(await asUser(pool, a!.id, `select id from public.profiles where id = $1`, [a!.id])).toHaveLength(1);
  });

  it("the stats query is rate limited", async () => {
    const [a] = await fans(1);
    for (let i = 0; i < 30; i++) expect((await rpc(a!.id, "my_analytics", [{}])).ok).toBe(true);
    expect((await rpc(a!.id, "my_analytics", [{}])).reason).toBe("rate_limited");
  });
});

describe("admin roles", () => {
  it("fans are refused everywhere; moderators moderate; only admins touch games and roles", async () => {
    const [fan, mod, admin] = await fans(3);
    expect(await grantAdmin(pool, admin!.name)).toBe(true);
    expect(await grantAdmin(pool, mod!.name, "moderator")).toBe(true);
    expect(await rpc(fan!.id, "get_my_admin_role")).toEqual({ ok: true, role: null });
    expect((await rpc(mod!.id, "get_my_admin_role")).role).toBe("moderator");
    const g = scriptedGame(); await engine.handle(g.info);
    const gameId = (await q(`select id from public.games where provider_game_id = $1`, [g.pid]))[0].id;
    for (const [fn, args] of [["admin_overview", []], ["admin_reports", ["open", 10]], ["admin_find_user", [fan!.name]], ["admin_games", ["2026-12-21"]],
      ["admin_pause_game", [gameId, true]], ["admin_set_role", [fan!.name, "admin"]], ["admin_reset_username", [mod!.id]]] as const) {
      expect((await rpc(fan!.id, fn, [...args])).reason, fn).toBe("forbidden");
    }
    expect((await rpc(mod!.id, "admin_overview")).ok).toBe(true);
    expect((await rpc(mod!.id, "admin_pause_game", [gameId, true])).reason).toBe("forbidden");
    expect((await rpc(mod!.id, "admin_set_role", [fan!.name, "admin"])).reason).toBe("forbidden");
    expect((await rpc(admin!.id, "admin_set_role", [fan!.name, "moderator"])).ok).toBe(true);
    expect((await rpc(fan!.id, "get_my_admin_role")).role).toBe("moderator");
    expect((await rpc(admin!.id, "admin_set_role", [fan!.name, null])).ok).toBe(true);
    expect((await rpc(admin!.id, "admin_set_role", [admin!.name, null])).reason).toBe("self");
    // Nobody signed in as a fan can grant themselves a role.
    await expect(asUser(pool, fan!.id, `insert into public.admins (user_id, role, granted_by) values ($1, 'admin', 'me')`, [fan!.id])).rejects.toThrow(/permission denied/);
    const log = await q(`select action from public.audit_log where actor = $1 order by id`, [`admin:${admin!.id}`]);
    expect(log.map((r) => r.action)).toEqual(["set_role", "set_role"]);
  });

  it("pause stops picks until an admin resumes; resume doesn't override a feed or weather pause", async () => {
    const [admin, fan] = await fans(2);
    await grantAdmin(pool, admin!.name);
    const g = scriptedGame();
    await engine.handle(g.info); await engine.handle(g.status("live")); await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    expect((await rpc(admin!.id, "admin_pause_game", [ab.game_id, true])).ok).toBe(true);
    expect((await pickAs(pool, fan!.id, ab.id, "HIT")).reason).toBe("paused");
    expect((await rpc(admin!.id, "admin_pause_game", [ab.game_id, false])).ok).toBe(true);
    expect((await pickAs(pool, fan!.id, ab.id, "HIT")).ok).toBe(true);
    await engine.handle(g.status("suspended"));
    expect((await rpc(admin!.id, "admin_pause_game", [ab.game_id, false])).reason).toBe("not_paused_by_admin");
  });
});

describe("admin void (points change only in the worker)", () => {
  it("reverses a settled at-bat through the ledger, tells the fans, and the feed can't undo it", async () => {
    const [admin, winner, loser] = await fans(3);
    await grantAdmin(pool, admin!.name);
    const g = scriptedGame();
    await engine.handle(g.info); await engine.handle(g.status("live")); await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, winner!.id, ab.id, "HIT"); await pickAs(pool, loser!.id, ab.id, "WALK");
    await engine.handle(g.ev("PITCH", 0)); await engine.handle(g.ev("AT_BAT_RESULT", 0));
    const paid = async (u: string) => Number((await q(`select coalesce(sum(points), 0) s from public.point_transactions where user_id = $1`, [u]))[0].s);
    expect(await paid(winner!.id)).toBeGreaterThan(0);

    expect((await rpc(admin!.id, "admin_request_void", [ab.id, "no"])).reason).toBe("reason_required");
    expect((await rpc(admin!.id, "admin_request_void", [ab.id, "Feed sent the wrong batter"])).ok).toBe(true);
    expect((await rpc(admin!.id, "admin_request_void", [ab.id, "Feed sent the wrong batter"])).reason).toBe("already_pending");
    expect(await paid(winner!.id)).toBeGreaterThan(0); // nothing changes until the worker runs

    expect(await processAdminCommands(pool, engine)).toEqual({ done: 1, failed: 0 });
    expect(await paid(winner!.id)).toBe(0);
    const preds = await q(`select user_id, status, points_awarded, void_reason from public.predictions where at_bat_id = $1 order by user_id`, [ab.id]);
    expect(preds.every((p) => p.status === "void" && p.points_awarded === 0 && p.void_reason === "admin")).toBe(true);
    const note = (await q(`select body from public.notifications where user_id = $1 and type = 'scoring_correction'`, [winner!.id]))[0];
    expect(note.body).toMatch(/^An at-bat was voided by Diamond Pitch \(Feed sent the wrong batter\)\. Your pick there: \d+ → 0 points\.$/);
    expect((await q(`select state, admin_voided from public.at_bats where id = $1`, [ab.id]))[0]).toEqual({ state: "VOIDED", admin_voided: true });

    // A later scoring change from the feed is ignored for this at-bat.
    const r = await engine.handle(g.result(0, "double"));
    expect(r.effects).toEqual([{ type: "IGNORED", reason: "admin_voided" }]);
    expect(await paid(winner!.id)).toBe(0);
    expect((await rpc(admin!.id, "admin_request_void", [ab.id, "again please"])).reason).toBe("already_voided");

    const rec = await reconcile(pool);
    const mine = new Set([winner!.id, loser!.id]);
    expect([...rec.statsMismatches, ...rec.leaderboardMismatches].filter((m) => mine.has(m.userId))).toEqual([]);
    const ids = new Set((await q(`select id from public.predictions where at_bat_id = $1`, [ab.id])).map((p) => p.id));
    expect(rec.predictionMismatches.filter((m) => ids.has(m.predictionId))).toEqual([]);
    const log = await q(`select actor, action from public.audit_log where entity_id = $1 order by id`, [ab.id]);
    expect(log.map((x) => x.action)).toEqual(["request_void", "admin_void"]);
  });

  it("voids an open at-bat: picks void, no points, later results ignored", async () => {
    const [admin, fan] = await fans(2);
    await grantAdmin(pool, admin!.name);
    const g = scriptedGame();
    await engine.handle(g.info); await engine.handle(g.status("live")); await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, fan!.id, ab.id, "HIT");
    await rpc(admin!.id, "admin_request_void", [ab.id, "Wrong odds shown"]);
    expect(await processAdminCommands(pool, engine)).toEqual({ done: 1, failed: 0 });
    expect((await pickAs(pool, fan!.id, ab.id, "WALK")).ok).toBe(false);
    await engine.handle(g.ev("PITCH", 0)); await engine.handle(g.ev("AT_BAT_RESULT", 0));
    expect((await q(`select status, void_reason from public.predictions where user_id = $1`, [fan!.id]))[0]).toEqual({ status: "void", void_reason: "admin" });
    expect((await q(`select count(*)::int n from public.point_transactions where user_id = $1`, [fan!.id]))[0].n).toBe(0);
  });
});

describe("moderation", () => {
  it("reports queue, delete a message, reset a name (with a notice), record a suspension; all audited", async () => {
    const [mod, bad, reporter] = await fans(3);
    await grantAdmin(pool, mod!.name, "moderator");
    const g = scriptedGame(); await engine.handle(g.info);
    const gameId = (await q(`select id from public.games where provider_game_id = $1`, [g.pid]))[0].id;
    const party = (await q(`insert into public.watch_parties (game_id, name, host_id, invite_code) values ($1, 'Test party', $2, substr(md5(random()::text), 1, 10)) returning id`, [gameId, reporter!.id]))[0].id;
    const msg = (await q(`insert into public.party_messages (party_id, user_id, kind, body) values ($1, $2, 'chat', 'rude words') returning id`, [party, bad!.id]))[0].id;
    const rep = (await q(`insert into public.user_reports (reporter, reported, reason, message_id) values ($1, $2, 'harassment', $3) returning id`, [reporter!.id, bad!.id, msg]))[0].id;

    const list = await rpc(mod!.id, "admin_reports", ["open", 200]);
    const item = list.reports.find((r: any) => r.id === rep);
    expect(item).toMatchObject({ reason: "harassment", reported: { username: bad!.name, openReports: 1 }, message: { body: "rude words", deleted: false } });

    expect((await rpc(mod!.id, "admin_delete_message", [msg])).ok).toBe(true);
    const reset = await rpc(mod!.id, "admin_reset_username", [bad!.id]);
    expect(reset.username).toMatch(/^fan_[0-9a-f]{8}$/);
    expect((await q(`select display_name from public.profiles where id = $1`, [bad!.id]))[0].display_name).toBe("Fan");
    expect((await q(`select title from public.notifications where user_id = $1 and type = 'account'`, [bad!.id]))[0].title).toBe("Your name was reset");
    expect((await rpc(mod!.id, "admin_set_suspension", [bad!.id, 72, "harassment"])).ok).toBe(true);
    expect((await rpc(mod!.id, "admin_set_suspension", [mod!.id, 1, "x"])).reason).toBe("self");
    expect((await rpc(mod!.id, "admin_resolve_report", [rep, "actioned", "deleted + reset"])).ok).toBe(true);
    const found = (await rpc(mod!.id, "admin_find_user", [reset.username])).users[0];
    expect(found).toMatchObject({ id: bad!.id, reportsAgainst: 1 });
    expect(new Date(found.suspendedUntil).getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000);
    const actions = (await q(`select action from public.audit_log where actor = $1 order by id`, [`admin:${mod!.id}`])).map((r) => r.action);
    expect(actions).toEqual(["delete_message", "reset_username", "suspend", "report_actioned"]);
  });
});

describe("production supervisor", () => {
  const game = (pid: string, startOffsetMin: number, status = "scheduled"): ScheduledGame => ({
    providerGameId: pid, officialDate: "2026-07-04", scheduledStart: new Date(Date.parse("2026-07-04T23:00:00Z") + startOffsetMin * 60_000).toISOString(),
    home: { providerId: "10", abbreviation: "HOM", name: "Home Club" }, away: { providerId: "20", abbreviation: "AWY", name: "Away Club" },
    status: status as ScheduledGame["status"], detailedStatus: status,
  });

  it("follows games from 45 minutes before first pitch, never twice, never finished ones", () => {
    const now = Date.parse("2026-07-04T23:00:00Z");
    const games = [game("1", 30), game("2", 60), game("3", -120, "live"), game("4", -200, "final"), game("5", 45)];
    expect(gamesToFollow(games, new Set(), now).map((g) => g.providerGameId)).toEqual(["1", "3", "5"]);
    expect(gamesToFollow(games, new Set(["1"]), now + LEAD_MS).map((g) => g.providerGameId)).toEqual(["2", "3", "5"]);
  });

  it("starts a feed per due game; a failing feed doesn't stop the others and is retried", async () => {
    const tag = `sup${Date.now().toString(36)}`;
    const started: string[] = [];
    let failFirst = true;
    const sourceFor = (pid: string): GameEventSource => ({
      providerGameId: pid,
      async run(onEvent: (e: GameEvent) => Promise<void>) {
        started.push(pid);
        if (pid.endsWith("b") && failFirst) { failFirst = false; throw new Error("feed down"); }
        await new Promise((r) => setTimeout(r, 50));
        void onEvent;
      },
      stop() {},
    } as unknown as GameEventSource);
    const logs: string[] = [];
    const sup = new Supervisor({
      pool, engine, sourceFor, log: (m) => logs.push(m), now: () => Date.parse("2026-07-04T23:00:00Z"),
      fetchSchedule: async () => [game(`${tag}a`, 10), game(`${tag}b`, 0, "live"), game(`${tag}c`, 300)],
    });
    await sup.schedulePass();
    expect(started.sort()).toEqual([`${tag}a`, `${tag}b`]);
    expect(logs.some((l) => l.includes(`feed ${tag}b stopped: feed down`))).toBe(true);
    await sup.schedulePass(); // a is still running: not started again; b failed: retried
    expect(started.filter((p) => p === `${tag}a`)).toHaveLength(1);
    expect(started.filter((p) => p === `${tag}b`)).toHaveLength(2);
    expect(sup.followingIds.sort()).toEqual([`${tag}a`, `${tag}b`]);
    expect((await q(`select count(*)::int n from public.games where provider_game_id like $1`, [`${tag}%`]))[0].n).toBe(3);
    sup.stop();
  });
});
