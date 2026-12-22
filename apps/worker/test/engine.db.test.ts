import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { atBat, ledgerFor, makeEngine, makeTestPool, newFan, scriptedGame } from "./helpers";
import type { GameEngine } from "../src/engine";

let pool: pg.Pool;
let engine: GameEngine;
beforeAll(() => { pool = makeTestPool(); engine = makeEngine(pool); });
afterAll(async () => { await pool.end(); });

const pick = async (client: Awaited<ReturnType<typeof newFan>>["client"], atBatId: string, outcome: string | null) => {
  const { data, error } = await client.rpc("submit_prediction", { p_at_bat_id: atBatId, p_outcome: outcome });
  if (error) throw error;
  return data as { ok: boolean; reason?: string; cleared?: boolean; prediction?: { outcome: string; points_if_correct: number } };
};

async function startGame(g: ReturnType<typeof scriptedGame>) {
  await engine.handle(g.info);
  await engine.handle(g.status("live"));
}

describe("prediction lifecycle (server-authoritative)", () => {
  it("open -> pick -> change -> lock -> settle, paid exactly once from the snapshot", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    expect(ab.state).toBe("OPEN");
    expect(ab.current_snapshot_id).toBeTruthy();

    const fan = await newFan();
    expect((await pick(fan.client, ab.id, "STRIKEOUT")).ok).toBe(true);
    const changed = await pick(fan.client, ab.id, "HIT"); // change while OPEN
    expect(changed.ok).toBe(true);
    const snap = await pool.query(`select points from public.odds_snapshots where id = $1`, [ab.current_snapshot_id]);
    expect(changed.prediction!.points_if_correct).toBe(snap.rows[0].points.HIT);

    const lock = await engine.handle(g.ev("PITCH", 0, 0));
    expect(lock.effects.map((e) => e.type)).toContain("LOCK");
    expect((await atBat(pool, g.pid, 0)).state).toBe("LOCKED");

    // After lock: rejected, and the attempt is logged.
    const late = await pick(fan.client, ab.id, "HOME_RUN");
    expect(late).toMatchObject({ ok: false, reason: "locked" });
    const rej = await pool.query(`select reason from public.prediction_rejections where at_bat_id = $1`, [ab.id]);
    expect(rej.rows.map((r) => r.reason)).toContain("not_open:LOCKED");

    await engine.handle(g.ev("PITCH", 0, 1));
    await engine.handle(g.ev("PITCH", 0, 2));
    const res = g.ev("AT_BAT_RESULT", 0);
    await engine.handle(res);
    const dup = await engine.handle(res); // duplicate delivery
    expect(dup.duplicate).toBe(true);

    const settled = await atBat(pool, g.pid, 0);
    expect(settled).toMatchObject({ state: "SETTLED", outcome: "HIT", version: 1 });
    expect(await ledgerFor(pool, fan.userId)).toEqual([{ kind: "award", points: snap.rows[0].points.HIT }]);
    const p = await pool.query(`select status, points_awarded from public.predictions where user_id = $1`, [fan.userId]);
    expect(p.rows[0]).toEqual({ status: "won", points_awarded: snap.rows[0].points.HIT });
    const s = await pool.query(`select count(*)::int as n from public.settlements where at_bat_id = $1`, [ab.id]);
    expect(s.rows[0].n).toBe(1);
  });

  it("a pick can be cleared while open", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const fan = await newFan();
    await pick(fan.client, ab.id, "WALK");
    expect(await pick(fan.client, ab.id, null)).toMatchObject({ ok: true, cleared: true });
    const n = await pool.query(`select count(*)::int as n from public.predictions where user_id = $1`, [fan.userId]);
    expect(n.rows[0].n).toBe(0);
  });

  it("wrong pick loses (no ledger rows); void at-bat pays nothing and grades void", async () => {
    const g = scriptedGame({ ab0Result: "hit_by_pitch" });
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const a = await newFan();
    await pick(a.client, ab.id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.result(0, "hit_by_pitch"));
    expect((await atBat(pool, g.pid, 0)).state).toBe("VOIDED");
    const p = await pool.query(`select status, void_reason from public.predictions where user_id = $1`, [a.userId]);
    expect(p.rows[0]).toEqual({ status: "void", void_reason: "hit_by_pitch" });
    expect(await ledgerFor(pool, a.userId)).toEqual([]);
  });

  it("pitch-clock violation locks; intentional-walk signal locks", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 1));
    await engine.handle(g.ev("PITCHER_CHANGE", 1));
    const r = await engine.handle(g.ev("PITCH", 1, 0)); // the VP violation (not a real pitch)
    expect(r.effects.map((e) => e.type)).toEqual(["LOCK"]);

    await engine.handle(g.ev("AT_BAT_START", 3));
    const ibb = await engine.handle(g.ev("PITCH", 3, 0)); // "Automatic Ball - Intentional"
    expect(ibb.effects.map((e) => e.type)).toEqual(["LOCK"]);
    await engine.handle(g.ev("AT_BAT_RESULT", 3));
    expect((await atBat(pool, g.pid, 3))).toMatchObject({ state: "SETTLED", outcome: "WALK" });
  });

  it("pitching change before lock re-prices but keeps existing picks on their frozen odds", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 1));
    const before = await atBat(pool, g.pid, 1);
    const fan = await newFan();
    await pick(fan.client, before.id, "STRIKEOUT");
    await engine.handle(g.ev("PITCHER_CHANGE", 1));
    const after = await atBat(pool, g.pid, 1);
    expect(after.current_snapshot_id).not.toBe(before.current_snapshot_id);
    const p = await pool.query(`select status, snapshot_id from public.predictions where user_id = $1`, [fan.userId]);
    expect(p.rows[0]).toEqual({ status: "open", snapshot_id: before.current_snapshot_id });
  });

  it("pinch hitter before the first pitch voids existing picks; fans can re-pick on new odds", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 2));
    const ab = await atBat(pool, g.pid, 2);
    const fan = await newFan();
    await pick(fan.client, ab.id, "WALK");
    await engine.handle(g.ev("BATTER_CHANGE", 2));
    let p = await pool.query(`select status, void_reason from public.predictions where user_id = $1`, [fan.userId]);
    expect(p.rows[0]).toEqual({ status: "void", void_reason: "batter_changed" });
    const re = await pick(fan.client, ab.id, "WALK");
    expect(re.ok).toBe(true);
    const ab2 = await atBat(pool, g.pid, 2);
    await engine.handle(g.ev("PITCH", 2, 0));
    for (let i = 1; i < 4; i++) await engine.handle(g.ev("PITCH", 2, i));
    await engine.handle(g.ev("AT_BAT_RESULT", 2));
    p = await pool.query(`select status, snapshot_id from public.predictions where user_id = $1`, [fan.userId]);
    expect(p.rows[0]).toEqual({ status: "won", snapshot_id: ab2.current_snapshot_id });
  });

  it("pinch hitter after the first pitch voids the at-bat", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const fan = await newFan();
    await pick(fan.client, ab.id, "HIT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle({ ...g.ev("BATTER_CHANGE", 2), atBatIndex: 0, idempotencyKey: `${g.pid}:ph-mid` } as never);
    await engine.handle(g.ev("AT_BAT_RESULT", 0));
    expect(await atBat(pool, g.pid, 0)).toMatchObject({ state: "VOIDED", void_reason: "pinch_hitter" });
    expect(await ledgerFor(pool, fan.userId)).toEqual([]);
  });

  it("feed lag: a pick made after the real first pitch (per provider time) is graded LATE", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const early = await newFan();
    await pick(early.client, ab.id, "HIT");
    const pitchTs = new Date().toISOString(); // the real first pitch happens now...
    await new Promise((r) => setTimeout(r, 1500)); // ...but our feed only delivers it 1.5 s later
    const sneaky = await newFan();
    expect((await pick(sneaky.client, ab.id, "HIT")).ok).toBe(true); // accepted at the time (still OPEN for us)
    await engine.handle(g.ev("PITCH", 0, 0, pitchTs));
    await engine.handle(g.ev("AT_BAT_RESULT", 0));
    const rows = await pool.query(`select user_id, status from public.predictions where at_bat_id = $1`, [ab.id]);
    const byUser = Object.fromEntries(rows.rows.map((r) => [r.user_id, r.status]));
    expect(byUser[early.userId]).toBe("won");
    expect(byUser[sneaky.userId]).toBe("late");
    expect(await ledgerFor(pool, sneaky.userId)).toEqual([]);
  });

  it("stale feed pauses predictions; recovery resumes them", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const fan = await newFan();
    await engine.setFeedHealth({ providerGameId: g.pid, ok: false, stale: true, error: "timeout" });
    expect(await pick(fan.client, ab.id, "HIT")).toMatchObject({ ok: false, reason: "paused" });
    await engine.setFeedHealth({ providerGameId: g.pid, ok: true, stale: false });
    expect((await pick(fan.client, ab.id, "HIT")).ok).toBe(true);
  });

  it("suspended game pauses predictions; resuming re-opens them", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const fan = await newFan();
    await engine.handle(g.status("suspended"));
    expect(await pick(fan.client, ab.id, "HIT")).toMatchObject({ ok: false, reason: "paused" });
    expect((await atBat(pool, g.pid, 0)).state).toBe("OPEN"); // at-bat survives the suspension
    await engine.handle(g.status("live"));
    expect((await pick(fan.client, ab.id, "HIT")).ok).toBe(true);
  });

  it("game ending cancels an open at-bat and voids a locked one", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("AT_BAT_START", 1));
    await engine.handle(g.status("final"));
    expect((await atBat(pool, g.pid, 0)).state).toBe("VOIDED");
    expect((await atBat(pool, g.pid, 1)).state).toBe("CANCELLED");
  });

  it("postponed game cancels its open at-bats", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    await engine.handle(g.status("postponed"));
    expect((await atBat(pool, g.pid, 0)).state).toBe("CANCELLED");
  });

  it("out-of-order delivery: result before pitches settles once; late pitches are ignored", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const fan = await newFan();
    await pick(fan.client, ab.id, "HIT");
    await engine.handle(g.ev("AT_BAT_RESULT", 0));
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.ev("PITCH", 0, 1));
    expect(await atBat(pool, g.pid, 0)).toMatchObject({ state: "SETTLED", version: 1 });
    expect((await ledgerFor(pool, fan.userId))).toHaveLength(1);
  });

  it("events for an at-bat that hasn't 'started' yet are buffered into the at-bat row safely", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("PITCH", 0, 0)); // pitch before AT_BAT_START
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    expect(ab.state).toBe("LOCKED"); // never opened for picks: no unfair window
    expect(ab.batter_id).toBeTruthy();
  });
});

describe("scoring corrections", () => {
  it("hit -> error -> hit: reversal, then adjustment; notifications and audit log; ledger nets to final", async () => {
    const g = scriptedGame();
    await startGame(g);
    await engine.handle(g.ev("AT_BAT_START", 0));
    const ab = await atBat(pool, g.pid, 0);
    const winner = await newFan();
    const loser = await newFan();
    await pick(winner.client, ab.id, "HIT");
    await pick(loser.client, ab.id, "STRIKEOUT");
    await engine.handle(g.ev("PITCH", 0, 0));
    await engine.handle(g.result(0, "single"));
    const award = (await ledgerFor(pool, winner.userId))[0]!.points;

    // Scorer changes the single to an error: at-bat becomes VOID.
    const c1 = await engine.handle(g.result(0, "field_error"));
    expect(c1.effects.map((e) => e.type)).toEqual(["CORRECTION", "VOID"]);
    expect(await ledgerFor(pool, winner.userId)).toEqual([{ kind: "award", points: award }, { kind: "reversal", points: -award }]);
    expect(await ledgerFor(pool, loser.userId)).toEqual([]);

    // And back to a hit.
    // The live poller gives a flip-back a fresh revision key (see live.ts); simulate that here.
    await engine.handle({ ...g.result(0, "single"), idempotencyKey: `${g.pid}:ab:0:result:single:rev1` } as never);
    const ledger = await ledgerFor(pool, winner.userId);
    expect(ledger.map((r) => r.kind)).toEqual(["award", "reversal", "adjustment"]);
    expect(ledger.reduce((a, r) => a + r.points, 0)).toBe(award);

    const notes = await pool.query(`select type, data from public.notifications where user_id = $1 and type = 'scoring_correction' order by created_at`, [winner.userId]);
    expect(notes.rows.map((n) => n.type)).toEqual(["scoring_correction", "scoring_correction"]);
    expect(notes.rows.map((n) => [n.data.before, n.data.after])).toEqual([[award, 0], [0, award]]);
    const loserNotes = await pool.query(`select count(*)::int n from public.notifications where user_id = $1 and type = 'scoring_correction'`, [loser.userId]);
    expect(loserNotes.rows[0].n).toBe(0); // unaffected users aren't told about a correction (badges like First Call are separate)

    const audit = await pool.query(`select count(*)::int n from public.audit_log where entity_id = $1 and action = 'scoring_correction'`, [ab.id]);
    expect(audit.rows[0].n).toBe(2);
    const versions = await pool.query(`select version, kind from public.settlements where at_bat_id = $1 order by version`, [ab.id]);
    expect(versions.rows).toEqual([{ version: 1, kind: "settle" }, { version: 2, kind: "correction" }, { version: 3, kind: "correction" }]);
  });

  it("the ledger is append-only even for the database owner role used by the worker", async () => {
    await expect(pool.query(`update public.point_transactions set points = 999`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`delete from public.settlements`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`update public.odds_snapshots set points = '{}'`)).rejects.toThrow(/append-only/);
  });
});
