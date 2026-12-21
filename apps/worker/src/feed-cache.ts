import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fetchFeed, parseFeed, type MlbFeed } from "@dp/providers";

/** Repo root = nearest ancestor whose package.json declares workspaces. */
function repoRoot(start = process.cwd()): string {
  let dir = resolve(/*turbopackIgnore: true*/ start);
  for (;;) {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg) && JSON.parse(readFileSync(pkg, "utf8")).workspaces) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(start);
    dir = up;
  }
}

/** Downloaded feeds live in data/cache (git-ignored: MLB data is not ours to redistribute). */
export function cacheDir(): string {
  return process.env.DP_CACHE_DIR ?? join(/*turbopackIgnore: true*/ repoRoot(), "data", "cache");
}

export async function loadFeedCached(gamePk: string): Promise<MlbFeed> {
  const dir = cacheDir();
  const file = join(dir, `${gamePk}.json`);
  if (existsSync(file)) return parseFeed(JSON.parse(readFileSync(file, "utf8")));
  const feed = await fetchFeed(gamePk);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(feed));
  return feed;
}
