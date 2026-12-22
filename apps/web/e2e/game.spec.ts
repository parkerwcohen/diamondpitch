import { expect, test } from "@playwright/test";

// One replay at a time: stop games left running by earlier tests.
test.beforeEach(async ({ request }) => { await request.delete("/api/dev/replay"); });

async function startReplay(request: import("@playwright/test").APIRequestContext, speed = 10) {
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed, pregameSec: 3 } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { gameId: string };
}

test("schedule loads and shows the replay panel", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start replay" })).toBeVisible();
});

test("full pick cycle: open → pick → locked → settled, points match the ledger", async ({ page, request }) => {
  const { gameId } = await startReplay(request);
  await page.goto(`/games/${gameId}`);
  await expect(page.getByTestId("countdown")).toBeVisible();

  const status = page.getByTestId("status");
  await expect(status).toContainText("Make your call", { timeout: 30_000 });
  const batter = (await page.getByTestId("batter").textContent())!;

  // Tap targets are big enough to hit while watching TV (≥ 44px).
  const box = await page.locator('[data-outcome="IN_PLAY_OUT"]').boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);

  await page.locator('[data-outcome="IN_PLAY_OUT"]').click();
  await expect(page.getByTestId("pick-message")).toContainText("Locked in");
  await expect(page.locator('[data-outcome="IN_PLAY_OUT"]')).toHaveAttribute("aria-pressed", "true");

  await expect(status).toContainText("Locked", { timeout: 30_000 });
  await expect(page.locator('[data-outcome="HIT"]')).toBeDisabled();

  // Wait until the at-bat we picked on is the "last at-bat" and shows our graded chip.
  const lastSection = page.getByRole("region", { name: "Last at-bat" });
  await expect(lastSection.locator('[data-testid^="chip-"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("last-result")).toContainText(batter.split(" ").at(-1)!);
  const chip = lastSection.locator('[data-testid^="chip-"]');
  const kind = (await chip.getAttribute("data-testid"))!;
  const points = Number(await page.getByTestId("points").textContent());
  if (kind === "chip-won") expect(points).toBe(Number((await chip.textContent())!.replace("+", "")));
  else expect(points).toBe(0);
});

test("clearing a pick works while the at-bat is open", async ({ page, request }) => {
  const { gameId } = await startReplay(request, 1);
  await page.goto(`/games/${gameId}`);
  await expect(page.getByTestId("status")).toContainText("Make your call", { timeout: 30_000 });
  const tile = page.locator('[data-outcome="WALK"]');
  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await tile.click();
  await expect(page.getByTestId("pick-message")).toContainText("Pick cleared");
  await expect(tile).toHaveAttribute("aria-pressed", "false");
});

test("odds info shows the player-specific model, its backtest status and the matchup stats", async ({ page, request }) => {
  const { gameId } = await startReplay(request, 1);
  await page.goto(`/games/${gameId}`);
  await expect(page.getByTestId("status")).toContainText("Make your call", { timeout: 30_000 });
  await page.getByRole("button", { name: "Odds info" }).click();
  await expect(page.getByTestId("model-name")).toHaveText("v1");
  await expect(page.getByTestId("validated")).toHaveText(/BACKTESTED|UNVALIDATED/);
  const stats = page.getByTestId("matchup-stats");
  await expect(stats).toBeVisible();
  await expect(stats).toContainText("Batter vs");
  await expect(stats).toContainText("Pitcher vs");
});
