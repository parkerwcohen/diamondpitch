/**
 * Diamond Pitch worker.
 *   npm run replay -- --game 776258 --speed 30            replay a finished game as if live
 *   npm run worker -- live --game 823244                  follow a real live game
 *   npm run worker -- schedule --date 2025-09-20          import a day's schedule
 * Options: --from <atBatIndex>  --pregame <seconds>  --run <id>  --outage <atBatIndex>:<seconds>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fetchFeed, fetchSchedule, MlbLiveSource, parseFeed, ReplaySource, type GameEventSource } from "@dp/providers";
import { makePool } from "./db.js";
import { GameEngine } from "./engine.js";
import { LeagueAverageOddsProvider } from "./odds-provider.js";

const CACHE = new URL("../../../data/cache/", import.meta.url);

export async function loadFeedCached(gamePk: string) {
  const file = new URL(`${gamePk}.json`, CACHE);
  if (existsSync(file)) return parseFeed(JSON.parse(readFileSync(file, "utf8")));
  const feed = await fetchFeed(gamePk);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, JSON.stringify(feed));
  return feed;
}

async function main() {
  const [cmd = "help", ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      game: { type: "string" }, speed: { type: "string", default: "30" }, from: { type: "string" },
      pregame: { type: "string", default: "10" }, run: { type: "string" }, date: { type: "string" }, outage: { type: "string" },
    },
  });
  const pool = makePool();
  const engine = new GameEngine(pool, {
    odds: new LeagueAverageOddsProvider(),
    log: (m, x) => console.log(`[engine] ${m}`, x ?? ""),
  });

  try {
    if (cmd === "schedule") {
      const date = values.date ?? new Date().toISOString().slice(0, 10);
      const games = await fetchSchedule(date);
      for (const g of games) await engine.upsertScheduledGame(g);
      console.log(`imported ${games.length} games for ${date}`);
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
      console.log("commands: replay | live | schedule");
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
