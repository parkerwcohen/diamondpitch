/**
 * Load test against the LOCAL Supabase stack (never production).
 *   npm run loadtest -- --users 10000 --concurrency 250 --realtime 300
 *
 * 1. Creates N fans and signs a session token for each (local JWT secret).
 * 2. Pick storm: every fan picks on the same at-bat through the real REST API (submit_prediction),
 *    as phones would in the ~20 seconds between "batter up" and the first pitch.
 * 3. Settlement: the worker locks and settles the at-bat for all N picks. Timed separately: the part that
 *    blocks the game (ledger, stats, leaderboards) and the background part (ranks, badges, challenges).
 * 4. Read storm: every fan loads the global leaderboard and their summary (what phones do after a result).
 * 5. Realtime: R phones subscribe to the game's private live channel; we time delivery of the next at-bat.
 * 6. A second at-bat (returning fans), then the game ends: recaps and awards for everyone.
 * 7. Checks the ledger adds up.
 */
import { createHmac, createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { createClient } from "@supabase/supabase-js";
import { makeTestPool, scriptedGame, atBat } from "../apps/worker/test/helpers";
import { GameEngine } from "../apps/worker/src/engine";
import { LeagueAverageOddsProvider } from "../apps/worker/src/odds-provider";

const { values } = parseArgs({ options: {
  users: { type: "string", default: "10000" }, concurrency: { type: "string", default: "250" }, realtime: { type: "string", default: "300" },
} });
const N = Number(values.users), C = Number(values.concurrency), RT = Number(values.realtime);
const API = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const ANON = process.env.SUPABASE_ANON_KEY ?? "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const SECRET = process.env.SUPABASE_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long"; // local default only
if (!/127\.0\.0\.1|localhost/.test(API)) throw new Error("Load test runs against the local stack only.");

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/**
 * Session tokens signed like real ones. The local auth server signs with an EC development key (realtime only
 * accepts those); we read it from the local auth container. Falls back to the legacy HS256 secret (REST only).
 */
let ecKey: { kid: string; key: KeyObject } | null = null;
try {
  const env = execFileSync("docker", ["inspect", "supabase_auth_diamondpitch", "--format", "{{range .Config.Env}}{{println .}}{{end}}"]).toString();
  const jwk = JSON.parse(env.split("\n").find((l) => l.startsWith("GOTRUE_JWT_KEYS="))!.slice("GOTRUE_JWT_KEYS=".length))[0];
  ecKey = { kid: jwk.kid, key: createPrivateKey({ key: jwk, format: "jwk" }) };
} catch { console.log("(local EC signing key not found: realtime phones will be refused)"); }
function jwt(sub: string) {
  const claims = { sub, role: "authenticated", aud: "authenticated", iss: `${API}/auth/v1`, exp: Math.floor(Date.now() / 1000) + 3600, is_anonymous: true };
  if (ecKey) {
    const head = b64({ alg: "ES256", typ: "JWT", kid: ecKey.kid }), body = b64(claims);
    return `${head}.${body}.${sign("sha256", Buffer.from(`${head}.${body}`), { key: ecKey.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  }
  const head = b64({ alg: "HS256", typ: "JWT" }), body = b64(claims);
  return `${head}.${body}.${createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0; };
const fmt = (xs: number[]) => `p50 ${pct(xs, 50).toFixed(0)} ms · p95 ${pct(xs, 95).toFixed(0)} ms · p99 ${pct(xs, 99).toFixed(0)} ms · max ${Math.max(...xs).toFixed(0)} ms`;
const sec = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

async function storm<T>(items: T[], worker: (x: T) => Promise<void>) {
  let i = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: Math.min(C, items.length) }, async () => { while (i < items.length) await worker(items[i++]!); }));
  return (performance.now() - t0) / 1000;
}
async function rpc(token: string, fn: string, args: object) {
  const t = performance.now();
  const r = await fetch(`${API}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(args) });
  const body = await r.json().catch(() => null);
  return { ms: performance.now() - t, status: r.status, body };
}

async function main() {
  const pool = makeTestPool();
  // As in production: ranks, badges and challenges are processed in the background after each settlement commits.
  const engine = new GameEngine(pool, { odds: new LeagueAverageOddsProvider(), backgroundRetention: true });
  const until = async (sql: string, params: unknown[]) => {
    const t0 = performance.now();
    while (!(await pool.query(sql, params)).rows[0].done) await new Promise((r) => setTimeout(r, 100));
    return performance.now() - t0;
  };
  console.log(`Load test: ${N} fans, ${C} requests in flight, ${RT} realtime phones (local stack; Postgres, the API and this script share 4 CPUs)\n`);

  // 1. Fans
  let t = performance.now();
  const ids = Array.from({ length: N }, () => randomUUID());
  for (let i = 0; i < N; i += 2000) {
    await pool.query(
      `insert into auth.users (id, instance_id, aud, role, email, is_anonymous, created_at, updated_at)
       select u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', u::text || '@load.test', true, now(), now() from unnest($1::uuid[]) u`,
      [ids.slice(i, i + 2000)]);
  }
  const tokens = ids.map(jwt);
  console.log(`setup: ${N} fans in ${sec(performance.now() - t)}`);

  // A game far in the future so it doesn't touch anything else in the local database.
  const date = `29${String(10 + Math.floor(Math.random() * 89))}-0${1 + Math.floor(Math.random() * 8)}-1${Math.floor(Math.random() * 9)}`;
  const g = scriptedGame({ officialDate: date });
  await engine.handle(g.info); await engine.handle(g.status("live")); await engine.handle(g.ev("AT_BAT_START", 0));
  const ab = await atBat(pool, g.pid, 0);

  const outcomes = ["HIT", "STRIKEOUT", "IN_PLAY_OUT", "WALK", "HOME_RUN"];
  async function pickStorm(label: string, atBatId: string) {
    const lat: number[] = []; const res: Record<string, number> = {};
    const secs = await storm(tokens.map((tk, i) => [tk, outcomes[i % 5]!] as const), async ([tk, o]) => {
      const r = await rpc(tk, "submit_prediction", { p_at_bat_id: atBatId, p_outcome: o });
      lat.push(r.ms);
      const k = r.status !== 200 ? `http ${r.status}` : r.body?.ok ? "ok" : `refused: ${r.body?.reason}`;
      res[k] = (res[k] ?? 0) + 1;
    });
    console.log(`\n${label}: ${N} picks in ${secs.toFixed(1)} s = ${(N / secs).toFixed(0)} picks/s`);
    console.log(`  latency ${fmt(lat)}`);
    console.log(`  results ${JSON.stringify(res)}`);
  }
  async function settle(label: string, index: number) {
    let t0 = performance.now(); await engine.handle(g.ev("PITCH", index)); const lockMs = performance.now() - t0;
    t0 = performance.now(); await engine.handle(g.ev("AT_BAT_RESULT", index)); const settleMs = performance.now() - t0;
    const ranks = await until(`select not dirty and refreshed_at > now() - interval '1 minute' as done from public.leaderboard_rank_state where period_type = 'day' and period_start = $1
                               union all select false limit 1`, [date]);
    const bg = await until(`select not exists (select 1 from public.retention_queue) as done`, []);
    console.log(`\n${label}: lock ${lockMs.toFixed(0)} ms · settle ${N} picks ${sec(settleMs)} (the game waits only this long)`);
    console.log(`  background: leaderboard ranks ready ${sec(ranks)} later · badges & challenges done ${sec(bg)} after that`);
  }

  // 2 + 3. First at-bat: every fan's first pick ever (also earns the "First Call" badge: the heaviest case)
  await pickStorm("pick storm 1 (first picks ever)", ab.id);
  await settle("settlement 1", 0);

  // 4. Read storm
  const reads: number[] = []; let readErrors = 0;
  const rsecs = await storm(tokens, async (tk) => {
    const a = await rpc(tk, "get_leaderboard", { p_scope: "global", p_period: "day", p_league: null, p_date: date, p_limit: 50 });
    const b = await rpc(tk, "my_summary", {});
    reads.push(a.ms, b.ms);
    if (a.status !== 200 || !a.body?.ok || !a.body?.me || b.status !== 200) readErrors++;
  });
  console.log(`\nread storm (leaderboard + my summary): ${N * 2} requests in ${rsecs.toFixed(1)} s = ${(N * 2 / rsecs).toFixed(0)} req/s, ${readErrors} errors`);
  console.log(`  latency ${fmt(reads)}`);

  // 5. Realtime: phones on the game's private channel see the next at-bat open
  if (RT > 0) {
    const clients = Array.from({ length: RT }, (_, i) => createClient(API, ANON, { accessToken: async () => tokens[i]! }));
    const got: number[] = []; const seen = new Set<number>(); let sentAt = 0;
    const subscribed = await Promise.all(clients.map((cl, i) => new Promise<boolean>((resolve) => {
      cl.channel(`game:${ab.game_id}`, { config: { private: true } })
        .on("broadcast", { event: "at_bat" }, () => { if (!seen.has(i)) { seen.add(i); got.push(performance.now() - sentAt); } })
        // The first join can be refused while the client is still attaching its token; it retries by itself.
        .subscribe((s) => { if (s === "SUBSCRIBED") resolve(true); });
      setTimeout(() => resolve(false), 30_000);
    })));
    const ok = subscribed.filter(Boolean).length;
    await new Promise((r) => setTimeout(r, 2000));
    sentAt = performance.now();
    await engine.handle(g.ev("AT_BAT_START", 1));
    await new Promise((r) => setTimeout(r, 8000));
    console.log(`\nrealtime: ${ok}/${RT} phones connected; next at-bat delivered to ${got.length} of them${got.length ? ` · ${fmt(got)}` : ""}`);
    await Promise.all(clients.map((cl) => cl.removeAllChannels()));
  } else {
    await engine.handle(g.ev("AT_BAT_START", 1));
  }

  // 6. Second at-bat (returning fans), then game over
  const ab1 = await atBat(pool, g.pid, 1);
  await pickStorm("pick storm 2 (returning fans)", ab1.id);
  await settle("settlement 2", 1);
  t = performance.now(); await engine.handle(g.status("final")); const finalMs = performance.now() - t;
  const bgFinal = await until(`select not exists (select 1 from public.retention_queue) as done`, []);
  const recaps = (await pool.query(`select count(*)::int n from public.game_recaps where game_id = $1`, [ab.game_id])).rows[0].n;
  console.log(`\ngame final: ${recaps} recaps, awards and results notifications in ${sec(finalMs)} · challenges done ${sec(bgFinal)} later`);

  // 7. Ledger check
  const r = (await pool.query(
    `select count(*) filter (where p.status = 'won')::int won, count(*)::int graded, coalesce(sum(p.points_awarded), 0)::int awarded,
            (select coalesce(sum(t.points), 0)::int from public.point_transactions t where t.game_id = $1) ledger,
            (select coalesce(sum(l.points), 0)::int from public.leaderboard_entries l where l.period_type = 'day' and l.period_start = $2::date) board
       from public.predictions p where p.game_id = $1`, [ab.game_id, date])).rows[0];
  const good = r.awarded === r.ledger && r.ledger === r.board;
  console.log(`\nledger: ${r.graded} picks, ${r.won} correct, ${r.awarded} points awarded = ledger ${r.ledger} = day leaderboard ${r.board} → ${good ? "MATCHES" : "MISMATCH"}`);
  await pool.end();
  process.exit(good ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
