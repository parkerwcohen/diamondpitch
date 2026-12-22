import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => { await request.delete("/api/dev/replay"); });

test("animations: off by setting, stays off after reload, decorative overlays hidden", async ({ page }) => {
  await page.goto("/settings");
  const probe = () => page.evaluate(() => {
    const a = document.createElement("span"); a.className = "anim-pop"; document.body.append(a);
    const o = document.createElement("div"); o.className = "motion-only"; document.body.append(o);
    const r = { anim: getComputedStyle(a).animationName, overlay: getComputedStyle(o).display, flag: document.documentElement.dataset.motion };
    a.remove(); o.remove(); return r;
  });
  await page.getByRole("group", { name: "Animations", exact: true }).getByRole("button", { name: "On", exact: true }).click();
  expect(await probe()).toEqual({ anim: "pop", overlay: "block", flag: "on" });
  await page.getByRole("group", { name: "Animations", exact: true }).getByRole("button", { name: "Off", exact: true }).click();
  expect(await probe()).toEqual({ anim: "none", overlay: "none", flag: "off" });
  await page.reload();
  expect((await probe()).flag).toBe("off"); // applied before first paint, from this device's setting
  await expect(page.getByRole("group", { name: "Animations", exact: true }).getByRole("button", { name: "Off", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a perfect inning: recap with awards, achievements, challenges, stats", async ({ page, request }) => {
  // The last three at-bats of this game are all in-play outs in the bottom of the 9th.
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed: 5, pregameSec: 3, fromAtBat: 74 } });
  const { gameId } = (await res.json()) as { gameId: string };
  await page.goto(`/games/${gameId}`);
  for (let i = 0; i < 3; i++) {
    await expect(page.getByTestId("status")).toContainText("Make your call", { timeout: 60_000 });
    await page.locator('[data-outcome="IN_PLAY_OUT"]').click();
    await expect(page.getByTestId("pick-message")).toContainText("Locked in");
    await expect(page.getByTestId("status")).not.toContainText("Make your call", { timeout: 60_000 });
  }

  const recap = page.getByTestId("recap");
  await expect(recap).toBeVisible({ timeout: 120_000 }); // appears by itself when the game goes final
  await expect(recap).toContainText("Correct3");
  await expect(page.getByTestId("awards")).toContainText("Perfect Inning");
  await expect(page.getByTestId("recap-best")).toContainText("In-play out");
  const card = page.waitForResponse((r) => r.url().includes("/api/card/") && r.url().includes("size=story"));
  await recap.getByTestId("share-game").click();
  expect((await card).headers()["content-type"]).toContain("image/png");

  await page.goto("/achievements");
  for (const code of ["first_prediction", "first_correct", "perfect_inning"]) {
    await expect(page.locator(`[data-code="${code}"]`)).toHaveAttribute("data-earned", "");
  }
  await expect(page.locator('[data-code="season_champion"]')).not.toHaveAttribute("data-earned", "");

  await page.getByRole("link", { name: /Diamond Pitch/ }).click();
  await expect(page.getByTestId("challenges").locator("li")).toHaveCount(3);

  await page.goto("/profile/stats");
  await expect(page.getByTestId("stat-correct")).toContainText("3/3");
  await expect(page.getByTestId("not-enough")).toBeVisible(); // under 20 graded picks: no percentage
  await expect(page.getByTestId("by-outcome")).toContainText("(not enough data)");
  await page.getByLabel("Outcome", { exact: true }).selectOption("WALK");
  await expect(page.getByTestId("no-picks")).toHaveText("No picks match these filters.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await request.delete("/api/dev/replay");
});
