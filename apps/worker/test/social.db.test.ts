import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import webpush from "web-push";
// @ts-expect-error no types for http_ece (web-push's own dependency)
import ece from "http_ece";
import type { GameEngine } from "../src/engine";
import { sendPendingPush, urlFor, type PushSender } from "../src/push";
import { isBigCall, streakMilestone } from "../src/social";
import { asUser, atBat, bulkUsers, makeEngine, makeTestPool, pickAs, scriptedGame } from "./helpers";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

let seq = 0;
async function fans(n: number): Promise<Array<{ id: string; name: string }>> {
  const ids = await bulkUsers(pool, n);
  const tag = Date.now().toString(36).slice(-5);
  const out = ids.map((id) => ({ id, name: `s${tag}${seq++}` }));
  for (const f of out) await pool.query(`update public.profiles set username = $2, display_name = $2 where id = $1`, [f.id, f.name]);
  return out;
}
type R = { ok: boolean; reason?: string; [k: string]: any };
const rpc = async (userId: string, fn: string, args: unknown[] = []) =>
  (await asUser<{ r: R }>(pool, userId, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args))[0]!.r;
async function befriend(a: string, b: string) {
  await pool.query(`insert into public.friendships (user_a, user_b) values (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid)) on conflict do nothing`, [a, b]);
}
const notes = async (u: string, type?: string) =>
  (await pool.query(`select type, title, body, data, in_app, push from public.notifications where user_id = $1 ${type ? "and type = $2" : ""} order by created_at`, type ? [u, type] : [u])).rows;
const notify = (u: string, type: string, key?: string) => pool.query(`select public.notify($1, $2, 'T', 'B', '{}', $3)`, [u, type, key ?? null]);
async function liveGame(opts: { ab0Result?: string } = {}) {
  const g = scriptedGame({ ...opts, officialDate: `${2100 + Math.floor(Math.random() * 800)}-06-15` });
  await engine.handle(g.info);
  await engine.handle(g.status("live"));
  const gameId = (await pool.query(`select id from public.games where provider_game_id = $1`, [g.pid])).rows[0].id as string;
  return { g, gameId };
}

describe("pure rules", () => {
  it("streak milestones are 5, 10, 20, 30…; big calls are home runs or long shots", () => {
    expect([streakMilestone(3, 4), streakMilestone(4, 5), streakMilestone(9, 10), streakMilestone(10, 11), streakMilestone(19, 20)]).toEqual([null, 5, 10, null, 20]);
    expect(isBigCall("HOME_RUN", 20)).toBe(true);
    expect(isBigCall("HIT", 47)).toBe(false);
    expect(isBigCall("WALK", 180)).toBe(true);
    expect(urlFor("game_results", { gameId: "g1" })).toBe("/games/g1");
    expect(urlFor("party_invite", { code: "ABC" })).toBe("/parties/join/ABC");
  });
});

describe("notifications and preferences", () => {
  it("defaults, per-type switches, dedupe, and deleted accounts get nothing", async () => {
    const [a] = await fans(1);
    const prefs = await rpc(a!.id, "get_notification_preferences");
    const res = prefs.types.find((t: any) => t.type === "game_results");
    expect(res).toMatchObject({ in_app: true, push: false, email: false });
    expect(prefs.types.find((t: any) => t.type === "friend_request")).toMatchObject({ in_app: true, push: true });

    await notify(a!.id, "friend_request", "k1");
    await notify(a!.id, "friend_request", "k1"); // same key: once
    expect(await notes(a!.id)).toHaveLength(1);

    expect((await rpc(a!.id, "set_notification_preference", ["friend_request", "in_app", false])).ok).toBe(true);
    await notify(a!.id, "friend_request");
    expect((await notes(a!.id)).at(-1)).toMatchObject({ in_app: false, push: true }); // push only

    await rpc(a!.id, "set_notification_preference", ["friend_request", "push", false]);
    await notify(a!.id, "friend_request");
    expect(await notes(a!.id)).toHaveLength(2); // both off: not stored at all

    expect((await rpc(a!.id, "set_notification_preference", ["made_up", "push", true])).reason).toBe("type_invalid");
    expect((await rpc(a!.id, "set_notification_preference", ["friend_request", "sms", true])).reason).toBe("channel_invalid");

    const list = await rpc(a!.id, "get_notifications");
    expect(list.unread).toBe(1); // the push-only one isn't in the in-app list
    await rpc(a!.id, "mark_notifications_read", [null]);
    expect((await rpc(a!.id, "get_notifications")).unread).toBe(0);

    await pool.query(`update public.profiles set deleted_at = now() where id = $1`, [a!.id]);
    await notify(a!.id, "competition_won");
    expect(await notes(a!.id)).toHaveLength(2);
  });

  it("push devices: validated, capped, queued only when push is on", async () => {
    const [a] = await fans(1);
    expect((await rpc(a!.id, "save_push_subscription", ["http://insecure.example", "x".repeat(40), "y".repeat(16)])).reason).toBe("subscription_invalid");
    for (let i = 0; i < 11; i++) {
      expect((await rpc(a!.id, "save_push_subscription", [`https://push.example/${a!.id}/${i}`, "x".repeat(40), "y".repeat(16)])).ok).toBe(true);
    }
    expect((await pool.query(`select count(*)::int n from public.push_subscriptions where user_id = $1`, [a!.id])).rows[0].n).toBe(10);
    await notify(a!.id, "friend_request");   // push on by default
    await notify(a!.id, "game_results");     // push off by default
    const q = (await pool.query(`select n.type from public.push_outbox o join public.notifications n on n.id = o.notification_id where n.user_id = $1`, [a!.id])).rows;
    expect(q).toHaveLength(10);
    expect(q.every((r) => r.type === "friend_request")).toBe(true);
    await rpc(a!.id, "delete_push_subscription", [`https://push.example/${a!.id}/10`]);
    expect((await pool.query(`select count(*)::int n from public.push_subscriptions where user_id = $1`, [a!.id])).rows[0].n).toBe(9);
  });
});

describe("push sender", () => {
  async function queued(status: number[]) {
    const [a] = await fans(1);
    const endpoints = status.map((_, i) => `https://push.example/${a!.id}/${i}`);
    for (const e of endpoints) await rpc(a!.id, "save_push_subscription", [e, "x".repeat(40), "y".repeat(16)]);
    await notify(a!.id, "friend_request");
    const byEndpoint = new Map(endpoints.map((e, i) => [e, status[i]!]));
    return { a: a!, byEndpoint };
  }
  const only = (ids: Set<string>, inner: PushSender): PushSender => async (t, m) => (ids.has(t.endpoint) ? inner(t, m) : 999);

  it("sent, device gone (forgotten), retry then give up; each push sent once even with two workers", async () => {
    const { a, byEndpoint } = await queued([201, 410, 500]);
    const calls: string[] = [];
    const send = only(new Set(byEndpoint.keys()), async (t, m) => { calls.push(t.endpoint); expect(m.url).toBe("/friends"); return byEndpoint.get(t.endpoint)!; });
    // Other tests' rows may be pending too: our sender reports 999 (= retry) for them, harmless.
    const [r1, r2] = await Promise.all([sendPendingPush(pool, send), sendPendingPush(pool, send)]);
    expect(calls.sort()).toEqual([...byEndpoint.keys()].sort()); // no endpoint twice
    expect(r1.sent + r2.sent).toBeGreaterThanOrEqual(1);
    const subs = (await pool.query(`select endpoint from public.push_subscriptions where user_id = $1`, [a.id])).rows.map((r) => r.endpoint);
    expect(subs).toHaveLength(2); // the 410 device is gone
    for (let i = 0; i < 5; i++) await sendPendingPush(pool, send);
    const st = (await pool.query(
      `select o.status, o.attempts from public.push_outbox o join public.notifications n on n.id = o.notification_id where n.user_id = $1 order by o.status`, [a.id])).rows;
    expect(st).toEqual([{ status: "failed", attempts: 5 }, { status: "sent", attempts: 1 }]);
  });

  it("doesn't buzz the phone for something already read in the app", async () => {
    const { a, byEndpoint } = await queued([201]);
    await rpc(a.id, "mark_notifications_read", [null]);
    let called = 0;
    await sendPendingPush(pool, only(new Set(byEndpoint.keys()), async () => { called++; return 201; }));
    expect(called).toBe(0);
  });

  it("real Web Push encryption: a browser key pair can decrypt what we send", async () => {
    const browser = createECDH("prime256v1");
    browser.generateKeys();
    const authSecret = randomBytes(16);
    const vapid = webpush.generateVAPIDKeys();
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: { p256dh: browser.getPublicKey("base64url"), auth: authSecret.toString("base64url") } };
    const payload = JSON.stringify({ title: "CALLED IT.", body: "Home run!", url: "/games/x", tag: "big_call" });
    const req = webpush.generateRequestDetails(sub, payload, { vapidDetails: { subject: "mailto:test@example.com", publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 60 });
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(String(req.headers.Authorization)).toMatch(/^vapid t=.+, k=/);
    const plain = ece.decrypt(req.body, { version: "aes128gcm", privateKey: browser, authSecret });
    expect(JSON.parse(plain.toString())).toMatchObject({ title: "CALLED IT." });
  });
});

describe("events from games", () => {
  it("a home run call goes to friends' feeds; strangers, private profiles and blocks don't see it", async () => {
    const [a, friend, stranger, privateFriend] = await fans(4);
    await befriend(a!.id, friend!.id);
    await befriend(privateFriend!.id, friend!.id);
    await pool.query(`update public.profiles set profile_visibility = 'private' where id = $1`, [privateFriend!.id]);
    const { g } = await liveGame({ ab0Result: "home_run" });
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, a!.id, ab.id, "HOME_RUN");
    await pickAs(pool, privateFriend!.id, ab.id, "HOME_RUN");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0));

    const feed = await rpc(friend!.id, "get_feed", ["friends", null, null, 30]);
    const items = feed.items.filter((i: any) => i.data.atBatId === ab.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "big_call", actor: { username: a!.name }, data: { outcome: "HOME_RUN" } });
    expect((await rpc(stranger!.id, "get_feed", ["friends", null, null, 30])).items.filter((i: any) => i.data.atBatId === ab.id)).toHaveLength(0);
    // The private fan still sees their own.
    expect((await rpc(privateFriend!.id, "get_feed", ["friends", null, null, 30])).items.some((i: any) => i.data.atBatId === ab.id && i.isSelf)).toBe(true);

    // Reactions: friends can react, strangers can't.
    const r = await rpc(friend!.id, "toggle_reaction", ["activity", items[0].id, "🔥"]);
    expect(r.reactions).toEqual({ counts: { "🔥": 1 }, mine: ["🔥"] });
    expect((await rpc(friend!.id, "toggle_reaction", ["activity", items[0].id, "🔥"])).reactions.counts).toEqual({});
    expect((await rpc(stranger!.id, "toggle_reaction", ["activity", items[0].id, "🔥"])).reason).toBe("not_found");
    expect((await rpc(friend!.id, "toggle_reaction", ["activity", items[0].id, "💩"])).reason).toBe("emoji_invalid");

    await rpc(friend!.id, "block_user", [a!.name]);
    expect((await rpc(friend!.id, "get_feed", ["friends", null, null, 30])).items.filter((i: any) => i.data.atBatId === ab.id)).toHaveLength(0);
  });

  it("streak milestone and 'a friend passed you' (once a day)", async () => {
    const [a, b] = await fans(2);
    await befriend(a!.id, b!.id);
    const { g } = await liveGame();
    const date = (await pool.query(`select official_date::text d from public.games where provider_game_id = $1`, [g.pid])).rows[0].d;
    await pool.query(`insert into public.user_stats (user_id, current_streak, longest_streak) values ($1, 4, 4)
                      on conflict (user_id) do update set current_streak = 4, longest_streak = greatest(public.user_stats.longest_streak, 4)`, [a!.id]);
    await pool.query(`insert into public.leaderboard_entries (period_type, period_start, user_id, points) values ('season', public.period_start('season', $2::date), $1, 10)`, [b!.id, date]);
    await engine.handle(g.ev("AT_BAT_START", 0));
    await pickAs(pool, a!.id, (await atBat(pool, g.pid, 0)).id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0)); // single: A from 0 to ~47 season points, streak 5

    expect((await notes(a!.id, "streak_milestone"))[0]).toMatchObject({ title: "🔥 5 in a row!" });
    expect((await pool.query(`select data from public.activity where user_id = $1 and type = 'streak'`, [a!.id])).rows[0].data).toEqual({ streak: 5 });
    const passed = await notes(b!.id, "friend_passed_you");
    expect(passed).toHaveLength(1);
    expect(passed[0].title).toBe(`${a!.name} passed you`);
    expect(passed[0].push).toBe(false); // chatty type: in-app only by default
  });

  it("favorite team alert when a real (non-replay) game goes live, once", async () => {
    const [fan] = await fans(1);
    const { gameId } = await liveGame();
    await pool.query(`update public.games set is_replay = false where id = $1`, [gameId]);
    const home = (await pool.query(`select home_team_id from public.games where id = $1`, [gameId])).rows[0].home_team_id;
    await pool.query(`update public.profiles set favorite_team_id = $2 where id = $1`, [fan!.id, home]);
    await pool.query(`select public.on_game_live($1)`, [gameId]);
    await pool.query(`select public.on_game_live($1)`, [gameId]);
    const n = await notes(fan!.id, "favorite_team_starting");
    expect(n).toHaveLength(1);
    expect(n[0].data).toEqual({ gameId });
  });
});

describe("watch parties", () => {
  it("create, join by code, preview, limits, leave rules, host-only controls", async () => {
    const [host, b, c] = await fans(3);
    const { gameId } = await liveGame();
    expect((await rpc(host!.id, "create_watch_party", [gameId, "x"])).reason).toBe("name_invalid");
    const p = await rpc(host!.id, "create_watch_party", [gameId, "  Braves   bar  night "]);
    expect(p.ok).toBe(true);
    expect(p.inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    const pv = await rpc(b!.id, "party_preview", [p.inviteCode.toLowerCase()]);
    expect(pv).toMatchObject({ ok: true, name: "Braves bar night", members: 1, isMember: false, game: { away: "AWY", home: "HOM" } });
    expect((await rpc(b!.id, "get_watch_party", [p.partyId])).reason).toBe("not_member");
    expect((await rpc(b!.id, "join_watch_party", [p.inviteCode])).status).toBe("joined");
    expect((await rpc(b!.id, "join_watch_party", [p.inviteCode])).status).toBe("already_member");

    const party = await rpc(b!.id, "get_watch_party", [p.partyId]);
    expect(party.members.map((m: any) => m.role).sort()).toEqual(["host", "member"]);
    expect((await rpc(b!.id, "party_host_action", [p.partyId, "chat_off"])).reason).toBe("forbidden");
    expect((await rpc(host!.id, "leave_watch_party", [p.partyId])).reason).toBe("host_must_end");

    await pool.query(`update public.watch_parties set member_limit = 2 where id = $1`, [p.partyId]);
    expect((await rpc(c!.id, "join_watch_party", [p.inviteCode])).reason).toBe("party_full");

    expect((await rpc(host!.id, "party_host_action", [p.partyId, "remove", b!.name])).ok).toBe(true);
    expect((await rpc(b!.id, "join_watch_party", [p.inviteCode])).reason).toBe("removed");
    expect((await rpc(b!.id, "get_party_messages", [p.partyId, null, 50])).reason).toBe("not_member");

    const rot = await rpc(host!.id, "party_host_action", [p.partyId, "rotate_code"]);
    expect((await rpc(c!.id, "party_preview", [p.inviteCode])).reason).toBe("not_found");
    expect((await rpc(host!.id, "party_host_action", [p.partyId, "end"])).ok).toBe(true);
    expect((await rpc(c!.id, "join_watch_party", [rot.inviteCode])).reason).toBe("party_ended");
    expect((await rpc(host!.id, "send_party_message", [p.partyId, "hello"])).reason).toBe("party_ended");
  });

  it("chat: filter, masking, links, rate limit, duplicates, mute, chat off, delete, blocks, reactions, reports", async () => {
    const [host, b, c] = await fans(3);
    const { gameId } = await liveGame();
    const p = await rpc(host!.id, "create_watch_party", [gameId, "Chat test"]);
    await rpc(b!.id, "join_watch_party", [p.inviteCode]);
    await rpc(c!.id, "join_watch_party", [p.inviteCode]);
    const say = (u: string, body: string) => rpc(u, "send_party_message", [p.partyId, body]);

    // Whole words only: names and words that merely contain a bad word pass untouched.
    expect((await say(b!.id, "Dickerson took a grape-sized bruise, Scunthorpe style")).body).toBe("Dickerson took a grape-sized bruise, Scunthorpe style");
    expect((await say(b!.id, "what a shit call")).body).toBe("what a **** call");
    expect((await say(b!.id, "you f4ggot")).reason).toBe("inappropriate");
    expect((await say(b!.id, "free picks at bit.ly/abc")).reason).toBe("links_not_allowed");
    expect((await say(b!.id, "   ")).reason).toBe("empty");
    expect((await say(b!.id, "x".repeat(281))).reason).toBe("too_long");
    expect((await say(b!.id, "what a shit call")).reason).toBe("duplicate");

    for (let i = 0; i < 6; i++) expect((await say(c!.id, `msg ${i}`)).ok).toBe(true);
    // 8 per 20 seconds
    expect((await say(c!.id, "msg 6")).ok).toBe(true);
    expect((await say(c!.id, "msg 7")).ok).toBe(true);
    expect((await say(c!.id, "msg 8")).reason).toBe("rate_limited");

    await rpc(host!.id, "party_host_action", [p.partyId, "mute", b!.name, 5]);
    expect((await say(b!.id, "let me talk")).reason).toBe("muted");
    expect((await rpc(b!.id, "get_watch_party", [p.partyId])).mutedUntil).toBeTruthy();
    await rpc(host!.id, "party_host_action", [p.partyId, "unmute", b!.name]);
    await rpc(host!.id, "party_host_action", [p.partyId, "chat_off"]);
    expect((await say(b!.id, "anyone?")).reason).toBe("chat_off");
    expect((await say(host!.id, "Chat's off for the 9th")).ok).toBe(true); // host can still talk
    await rpc(host!.id, "party_host_action", [p.partyId, "chat_on"]);

    const m = await say(b!.id, "Rally caps on");
    expect((await rpc(c!.id, "delete_party_message", [m.id])).reason).toBe("forbidden");
    const m2 = await say(b!.id, "Delete me");
    expect((await rpc(b!.id, "delete_party_message", [m2.id])).ok).toBe(true);   // own message
    const m3 = await say(b!.id, "Host deletes me");
    expect((await rpc(host!.id, "delete_party_message", [m3.id])).ok).toBe(true); // host moderation
    const bodies = async (u: string) => (await rpc(u, "get_party_messages", [p.partyId, null, 100])).messages.map((x: any) => x.body);
    expect(await bodies(c!.id)).toContain("Rally caps on");
    expect(await bodies(c!.id)).not.toContain("Delete me");
    expect(await bodies(c!.id)).not.toContain("Host deletes me");
    // Even reading the table directly (what Realtime does) hides deleted messages.
    expect((await asUser(pool, c!.id, `select body from public.party_messages where id = $1`, [m3.id]))).toHaveLength(0);
    expect((await asUser(pool, c!.id, `select body from public.party_messages where id = $1`, [m.id]))).toHaveLength(1);

    const rx = await rpc(c!.id, "toggle_reaction", ["message", m.id, "👏"]);
    expect(rx.reactions.counts).toEqual({ "👏": 1 });
    const [outsider] = await fans(1);
    expect((await rpc(outsider!.id, "toggle_reaction", ["message", m.id, "👏"])).reason).toBe("not_found");
    expect((await asUser(pool, outsider!.id, `select body from public.party_messages where id = $1`, [m.id]))).toHaveLength(0);

    expect((await rpc(c!.id, "report_message", [m.id, "harassment", "rude"])).ok).toBe(true);
    const rep = (await pool.query(`select reported, message_id, details from public.user_reports where reporter = $1`, [c!.id])).rows[0];
    expect(rep).toMatchObject({ reported: b!.id, message_id: m.id });
    expect(rep.details).toContain("Rally caps on");
    expect((await rpc(b!.id, "report_message", [m.id, "spam"])).reason).toBe("not_found"); // can't report yourself

    await rpc(c!.id, "block_user", [b!.name]);
    expect(await bodies(c!.id)).not.toContain("Rally caps on");
    expect(await bodies(host!.id)).toContain("Rally caps on");
  });

  it("picks stay hidden until the at-bat locks; party board, streak badge, game end crowns the winner", async () => {
    const [host, b, friend, stranger] = await fans(4);
    const { g, gameId } = await liveGame();
    const p = await rpc(host!.id, "create_watch_party", [gameId, "Picks test"]);
    await rpc(b!.id, "join_watch_party", [p.inviteCode]);
    await befriend(host!.id, friend!.id);
    expect((await rpc(host!.id, "invite_to_party", [p.partyId, friend!.name])).ok).toBe(true);
    expect((await notes(friend!.id, "party_invite"))[0].data).toMatchObject({ code: p.inviteCode });
    expect((await rpc(host!.id, "invite_to_party", [p.partyId, stranger!.name])).reason).toBe("friends_only");

    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, host!.id, ab.id, "HIT");
    await pickAs(pool, b!.id, ab.id, "STRIKEOUT");
    const open = await rpc(b!.id, "party_picks", [p.partyId]);
    expect(open.revealed).toBe(false);
    const hostRow = open.picks.find((x: any) => x.displayName === host!.name);
    expect(hostRow).toMatchObject({ picked: true, outcome: null }); // you see THAT they picked, not what
    expect(open.picks.find((x: any) => x.isSelf)).toMatchObject({ outcome: "STRIKEOUT" });

    await engine.handle(g.ev("PITCH", 0, 0)); // first pitch: locked
    const locked = await rpc(b!.id, "party_picks", [p.partyId]);
    expect(locked.revealed).toBe(true);
    expect(locked.picks.find((x: any) => x.displayName === host!.name).outcome).toBe("HIT");

    await engine.handle(g.ev("AT_BAT_RESULT", 0)); // single
    const after = await rpc(b!.id, "party_picks", [p.partyId]);
    expect(after.last.atBat).toMatchObject({ index: 0, state: "SETTLED", outcome: "HIT" });
    expect(after.last.picks.find((x: any) => x.displayName === host!.name)).toMatchObject({ outcome: "HIT", status: "won" });
    expect(after.last.picks.find((x: any) => x.isSelf)).toMatchObject({ outcome: "STRIKEOUT", status: "lost" });
    const board = await rpc(b!.id, "party_board", [p.partyId]);
    expect(board.rows[0]).toMatchObject({ displayName: host!.name, rank: 1, correct: 1, graded: 1, streak: 1 });
    expect(board.rows[0].points).toBeGreaterThan(0);
    expect(board.rows[1]).toMatchObject({ displayName: b!.name, points: 0, streak: 0 });
    expect((await rpc(stranger!.id, "party_board", [p.partyId])).reason).toBe("not_member");

    await engine.handle(g.status("final"));
    const ended = await rpc(b!.id, "get_watch_party", [p.partyId]);
    expect(ended.ended).toBe(true);
    const msgs = (await rpc(b!.id, "get_party_messages", [p.partyId, null, 100])).messages.map((x: any) => x.body);
    expect(msgs.some((x: string) => x.startsWith(`🏆 ${host!.name} wins the party`))).toBe(true);
    expect((await pool.query(`select data from public.activity where user_id = $1 and type = 'party_won'`, [host!.id])).rows[0].data.partyName).toBe("Picks test");
    expect((await notes(host!.id, "game_results"))[0].body).toMatch(/^You scored \d+ points \(1 of 1 correct\)\. You won \d awards?!$/);
    expect(await notes(b!.id, "game_results")).toHaveLength(1);
    await engine.handle(g.status("final", new Date(Date.now() + 1000).toISOString())); // replayed final: no repeats
    expect(await notes(host!.id, "game_results")).toHaveLength(1);
  });

  it("league feed shows joins; members only", async () => {
    const [owner, b, outsider] = await fans(3);
    const l = await rpc(owner!.id, "create_league", [`Feed ${Date.now() % 100000}`, "", "navy"]);
    const code = (await rpc(owner!.id, "get_league", [l.leagueId])).inviteCode;
    await rpc(b!.id, "join_league", [code]);
    const feed = await rpc(owner!.id, "get_feed", ["league", l.leagueId, null, 30]);
    expect(feed.items[0]).toMatchObject({ type: "joined_league", actor: { username: b!.name } });
    expect((await rpc(outsider!.id, "get_feed", ["league", l.leagueId, null, 30])).reason).toBe("not_member");
  });

  it("fans can't write any of it directly", async () => {
    const [a] = await fans(1);
    const { gameId } = await liveGame();
    const p = await rpc(a!.id, "create_watch_party", [gameId, "Write test"]);
    const attempts = [
      [`insert into public.party_messages (party_id, user_id, body) values ($1, $2, 'sneaky')`, [p.partyId, a!.id]],
      [`update public.watch_parties set chat_enabled = false where id = $1`, [p.partyId]],
      [`insert into public.watch_party_members (party_id, user_id, role) values ($1, gen_random_uuid(), 'host')`, [p.partyId]],
      [`insert into public.activity (user_id, type) values ($1, 'big_call')`, [a!.id]],
      [`insert into public.reactions (target_type, target_id, user_id, emoji) values ('activity', gen_random_uuid(), $1, '🔥')`, [a!.id]],
      [`insert into public.notifications (user_id, type, title) values ($1, 'competition_won', 'I won')`, [a!.id]],
      [`update public.notifications set title = 'x' where user_id = $1`, [a!.id]],
      [`insert into public.push_outbox (notification_id, subscription_id) values (gen_random_uuid(), gen_random_uuid())`, []],
      [`select public.notify($1, 'competition_won', 'x', 'y')`, [a!.id]],
      [`select public.on_game_final($1)`, [gameId]],
      [`select public.chat_moderate('x')`, []],
    ] as const;
    for (const [sql, args] of attempts) {
      await expect(asUser(pool, a!.id, sql, [...args]), sql).rejects.toThrow(/permission denied|violates row-level security/);
    }
    expect(await asUser(pool, a!.id, `select * from public.push_subscriptions`)).toHaveLength(0);
  });
});

describe("share cards", () => {
  it("only your own correct calls; a frozen snapshot anyone with the link can view; nothing else exposed", async () => {
    const [a, b] = await fans(2);
    const { g, gameId } = await liveGame();
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    await pickAs(pool, a!.id, ab.id, "HIT");
    await pickAs(pool, b!.id, ab.id, "WALK");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_RESULT", 0)); // single
    const pid = async (u: string) => (await pool.query(`select id from public.predictions where user_id = $1 and at_bat_id = $2`, [u, ab.id])).rows[0].id;
    const aPick = await pid(a!.id), bPick = await pid(b!.id);

    expect((await rpc(b!.id, "create_share_card", ["call", bPick])).reason).toBe("nothing_to_share"); // lost
    expect((await rpc(b!.id, "create_share_card", ["call", aPick])).reason).toBe("nothing_to_share"); // someone else's
    const card = await rpc(a!.id, "create_share_card", ["call", aPick]);
    expect(card.id).toMatch(/^[a-z2-9]{10}$/);
    expect((await rpc(a!.id, "create_share_card", ["call", aPick])).id).toBe(card.id); // same card again

    const viaAnon = (await asUser<{ r: R }>(pool, null, `select public.get_share_card($1) as r`, [card.id]))[0]!.r;
    expect(viaAnon).toMatchObject({ ok: true, kind: "call", data: { outcome: "HIT", name: a!.name, away: "AWY", home: "HOM" } });
    expect(viaAnon.data.points).toBeGreaterThan(0);
    await expect(asUser(pool, null, `select * from public.share_cards`)).rejects.toThrow(/permission denied/);
    await expect(asUser(pool, null, `select public.create_share_card('call', $1)`, [aPick])).rejects.toThrow(/permission denied/);

    const game = await rpc(b!.id, "create_share_card", ["game", gameId]);
    const gd = (await rpc(b!.id, "get_share_card", [game.id])).data;
    expect(gd).toMatchObject({ points: 0, correct: 0, graded: 1 });
    expect((await rpc(b!.id, "create_share_card", ["streak"])).reason).toBe("nothing_to_share"); // no 3+ streak
    expect((await rpc(a!.id, "create_share_card", ["bogus"])).reason).toBe("kind_invalid");

    await pool.query(`update public.profiles set deleted_at = now() where id = $1`, [a!.id]);
    expect((await rpc(b!.id, "get_share_card", [card.id])).reason).toBe("not_found"); // deleted accounts' cards disappear
  });
});
