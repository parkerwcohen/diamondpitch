/**
 * Diamond Pitch worker.
 *   npm run replay -- --game 776258 --speed 30            replay a finished game as if live
 *   npm run worker -- live --game 823244                  follow a real live game
 *   npm run worker -- schedule --date 2025-09-20          import a day's schedule
 *   npm run worker -- reconcile [--repair]                nightly check: stats, leaderboards and points vs the ledger
 *   npm run worker -- competitions                         freeze daily/weekly/season winners once their games are final
 *   npm run worker -- push [--watch]                       send queued web push notifications (needs VAPID_* env)
 *   npm run worker -- vapid-keys                           print a new VAPID key pair for web push
 *   npm run worker -- serve                                production: follow every game today, push, admin voids, competitions
 *   npm run worker -- admin [--watch]                      carry out void requests from the admin screen
 *   npm run worker -- grant-admin --user <name> [--role moderator]   make a fan an admin (first admin)
 * Options: --from <atBatIndex>  --pregame <seconds>  --run <id>  --outage <atBatIndex>:<seconds>
 */
import { parseArgs } from "node:util";
import { fetchSchedule, MlbLiveSource, ReplaySource, type GameEventSource } from "@dp/providers";
import { makePool } from "./db";
import { GameEngine } from "./engine";
import { defaultOddsProvider } from "./odds-v1";
import { loadFeedCached } from "./feed-cache";
import { reconcile } from "./reconcile";
import { finalizeCompetitions } from "./competitions";
import { sendPendingPush, vapidSender } from "./push";
import webpush from "web-push";
import { grantAdmin, processAdminCommands } from "./admin";
import { Supervisor } from "./serve";

async function main() {
  const [cmd = "help", ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      game: { type: "string" }, speed: { type: "string", default: "30" }, from: { type: "string" },
      pregame: { type: "string", default: "10" }, run: { type: "string" }, date: { type: "string" }, outage: { type: "string" },
      repair: { type: "boolean", default: false }, watch: { type: "boolean", default: false },
      user: { type: "string" }, role: { type: "string", default: "admin" },
    },
  });
  const pool = makePool();
  const engine = new GameEngine(pool, {
    odds: defaultOddsProvider(),
    log: (m, x) => console.log(`[engine] ${m}`, x ?? ""),
    backgroundRetention: cmd === "serve" || cmd === "live",
  });

  try {
    if (cmd === "schedule") {
      const date = values.date ?? new Date().toISOString().slice(0, 10);
      const games = await fetchSchedule(date);
      for (const g of games) await engine.upsertScheduledGame(g);
      console.log(`imported ${games.length} games for ${date}`);
      return;
    }
    if (cmd === "vapid-keys") {
      const k = webpush.generateVAPIDKeys();
      console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nVAPID_SUBJECT=mailto:you@example.com\nNEXT_PUBLIC_VAPID_PUBLIC_KEY=${k.publicKey}`);
      console.log("Keep the private key secret (server env only). Never commit it.");
      return;
    }
    if (cmd === "serve") {
      let push;
      try { push = vapidSender(); } catch (err) { console.log(`[serve] ${(err as Error).message}`); }
      const sup = new Supervisor({ pool, engine, fetchSchedule, sourceFor: (pid) => new MlbLiveSource(pid), push });
      const stop = () => { console.log("[serve] stopping"); sup.stop(); };
      process.on("SIGINT", stop); process.on("SIGTERM", stop);
      await sup.run();
      return;
    }
    if (cmd === "admin") {
      do {
        const r = await processAdminCommands(pool, engine);
        if (r.done + r.failed) console.log(`admin voids: ${r.done} done, ${r.failed} failed`);
        if (values.watch) await new Promise((res) => setTimeout(res, 3000));
      } while (values.watch);
      return;
    }
    if (cmd === "grant-admin") {
      if (!values.user || !["admin", "moderator"].includes(values.role!)) throw new Error("--user <username> [--role admin|moderator] is required");
      console.log((await grantAdmin(pool, values.user, values.role as "admin" | "moderator")) ? `${values.user} is now ${values.role}` : `no fan named ${values.user}`);
      return;
    }
    if (cmd === "push") {
      const send = vapidSender();
      do {
        const r = await sendPendingPush(pool, send);
        if (r.sent + r.gone + r.failed + r.retrying) console.log(`push: ${r.sent} sent, ${r.gone} devices gone, ${r.failed} failed, ${r.retrying} retrying`);
        if (values.watch) await new Promise((res) => setTimeout(res, 3000));
      } while (values.watch);
      return;
    }
    if (cmd === "competitions") {
      const r = await finalizeCompetitions(pool);
      for (const f of r.finalized) console.log(`finalized ${f.periodType} ${f.periodStart} ${f.scope}${f.leagueId ? ` ${f.leagueId}` : ""}: ${f.entrants} fans`);
      for (const w of r.waiting) console.log(`waiting (games not final yet): ${w}`);
      console.log(`${r.finalized.length} finalized, ${r.waiting.length} waiting`);
      return;
    }
    if (cmd === "reconcile") {
      const r = await reconcile(pool, { repair: values.repair });
      console.log(`checked ${r.checkedUsers} fans: ${r.statsMismatches.length} stats mismatches, ` +
        `${r.predictionMismatches.length} prediction/ledger mismatches, ${r.leaderboardMismatches.length} leaderboard mismatches, ${r.stuckPicks} stuck picks, repaired ${r.repaired}`);
      for (const m of r.leaderboardMismatches.slice(0, 20)) console.log(`  leaderboard ${m.periodType} ${m.periodStart} ${m.userId}: ${m.stored} vs ${m.truth}`);
      for (const m of r.statsMismatches.slice(0, 20)) console.log(`  ${m.userId}: ${m.diffs.join("; ")}`);
      for (const m of r.predictionMismatches.slice(0, 20)) console.log(`  prediction ${m.predictionId}: cache ${m.awarded} vs ledger ${m.ledger}`);
      console.log(r.ok ? "OK" : r.repaired ? "REPAIRED (stats and leaderboards only; the ledger never changes)" : "MISMATCH");
      process.exitCode = r.ok || r.repaired ? 0 : 1;
      return;
    }
    if (!values.game) throw new Error("--game <gamePk> is required");

    let source: GameEventSource;
    if (cmd === "replay") {
      const feed = await loadFeedCached(values.game);
      const [oAb, oSec] = (values.outage ?? "").split(":").map(Number);
      const replay = new ReplaySource(feed, {
        speed: Number(values.speed),
        runId: values.run ?? Date.now().toString(36),
        pregameMs: Number(values.pregame) * 1000,
        fromAtBat: values.from ? Number(values.from) : undefined,
        maxWaitMs: 15_000,
        outage: oAb !== undefined && !Number.isNaN(oAb) && oSec ? { atAtBat: oAb, durationMs: oSec * 1000 } : undefined,
      });
      console.log(`replaying ${values.game} at ${values.speed}x as ${replay.providerGameId}`);
      source = replay;
    } else if (cmd === "live") {
      source = new MlbLiveSource(values.game);
    } else {
      console.log("commands: serve | replay | live | schedule | reconcile | competitions | push | admin | grant-admin | vapid-keys");
      return;
    }

    process.on("SIGINT", () => source.stop());
    let n = 0;
    await source.run(
      async (e) => {
        const r = await engine.handle(e);
        n++;
        const interesting = r.effects.filter((x) => x.type !== "IGNORED").map((x) => x.type);
        if (e.kind !== "PITCH" || interesting.length) {
          const label = "atBatIndex" in e ? `#${e.atBatIndex} ` : "";
          console.log(`${e.providerTs.slice(11, 19)} ${e.kind} ${label}${"resultCode" in e ? e.resultCode : ""} ${interesting.join(",")}${r.duplicate ? " (dup)" : ""}`);
        }
      },
      async (h) => { await engine.setFeedHealth(h); if (!h.ok || h.stale) console.log("[feed]", h); },
    );
    console.log(`done: ${n} events`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
