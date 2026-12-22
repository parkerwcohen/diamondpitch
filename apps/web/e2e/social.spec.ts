import { expect, test, type Browser, type Page } from "@playwright/test";

// Two fans on two phones: each gets its own browser context (separate guest account).
async function fan(browser: Browser, name: string, contextOptions: Parameters<Browser["newContext"]>[0]): Promise<Page> {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit" }).click();
  const form = page.getByRole("form", { name: "Edit profile" });
  await form.locator('input[name="username"]').fill(name);
  await form.locator('input[name="display_name"]').fill(name.toUpperCase());
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("profile-username")).toContainText(`@${name}`);
  return page;
}
const unique = (p: string) => `${p}_${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;

test("bottom nav: Games, Live, Ranks, Leagues, More", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const label of ["Games", "Live", "Ranks", "Leagues", "More"]) await expect(nav.getByRole("link", { name: new RegExp(label) })).toBeVisible();
  await nav.getByRole("link", { name: /Ranks/ }).click();
  await expect(page.getByRole("heading", { name: "Leaderboards" })).toBeVisible();
});

test("friends: search, request, accept, head-to-head, friends leaderboard", async ({ browser }, info) => {
  const opts = info.project.use;
  const aName = unique("ana"), bName = unique("ben");
  const a = await fan(browser, aName, opts);
  const b = await fan(browser, bName, opts);

  await a.goto("/friends");
  await a.getByLabel("Find fans by username or name").fill(bName);
  const hit = a.getByTestId("search-results").getByRole("listitem").filter({ hasText: bName });
  await hit.getByRole("button", { name: "Add" }).click();
  await expect(a.getByTestId("friends-message")).toHaveText("Request sent.");
  await expect(hit).toContainText("Requested");

  await b.goto("/friends");
  const req = b.getByTestId("incoming").getByRole("listitem").filter({ hasText: aName.toUpperCase() });
  await req.getByRole("button", { name: "Accept" }).click();
  await expect(b.getByTestId("friends-list")).toContainText(aName.toUpperCase());

  await a.goto("/friends");
  await a.getByTestId("friends-list").getByRole("link", { name: new RegExp(bName.toUpperCase()) }).click();
  await expect(a.getByTestId("fan-name")).toHaveText(bName.toUpperCase());
  await expect(a.getByTestId("h2h-record")).toHaveText("0-0-0");

  await a.goto("/leaderboards");
  await a.getByTestId("scope").selectOption("friends");
  const rows = a.getByTestId("board-row");
  await expect(rows).toHaveCount(2);
  await expect(a.getByTestId("leaderboard")).toContainText(bName.toUpperCase());
  await expect(a.locator('[data-testid="board-row"][data-self]')).toContainText("(you)");
  for (const p of ["Today", "Week", "Month", "Season"]) {
    await a.getByRole("group", { name: "Period" }).getByRole("button", { name: p }).click();
    await expect(rows).toHaveCount(2);
  }
  await a.context().close(); await b.context().close();
});

test("leagues: create, invite by link, join, standings, make admin", async ({ browser }, info) => {
  const opts = info.project.use;
  const owner = await fan(browser, unique("own"), opts);
  const joinerName = unique("joi");
  const joiner = await fan(browser, joinerName, opts);

  await owner.goto("/leagues");
  await owner.getByRole("button", { name: "Create a league" }).click();
  const leagueName = `Tomahawk Crew ${Math.floor(Math.random() * 1000)}`;
  await owner.locator('input[name="league_name"]').fill(leagueName);
  await owner.locator('input[name="league_description"]').fill("Fridays at the bar");
  await owner.getByRole("button", { name: "red" }).click();
  await owner.getByRole("button", { name: "Create league" }).click();
  await expect(owner.getByTestId("league-name")).toHaveText(leagueName);
  const code = (await owner.getByTestId("invite-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z2-9]{8}$/);

  await joiner.goto(`/leagues/join/${code}`);
  await expect(joiner.getByTestId("join-name")).toHaveText(leagueName);
  await joiner.getByRole("button", { name: "Join league" }).click();
  await expect(joiner.getByTestId("league-name")).toHaveText(leagueName);
  await expect(joiner.getByTestId("leaderboard").getByTestId("board-row")).toHaveCount(2);

  await owner.reload();
  await owner.getByRole("group", { name: "Section" }).getByRole("button", { name: "Members" }).click();
  const row = owner.getByTestId("members").getByRole("listitem").filter({ hasText: joinerName.toUpperCase() });
  await row.getByRole("button", { name: "Make admin" }).click();
  await expect(owner.getByTestId("league-message")).toContainText("is now an admin");
  await expect(row).toContainText("admin");

  // A bad code explains itself.
  await joiner.goto("/leagues/join/ZZZZZZZZ");
  await expect(joiner.getByTestId("join-error")).toContainText("couldn't find");

  // The league shows up in the joiner's list and as a leaderboard scope.
  await joiner.goto("/leagues");
  await expect(joiner.getByTestId("my-leagues")).toContainText(leagueName);
  await joiner.goto("/leaderboards");
  await joiner.getByTestId("scope").selectOption({ label: `🏆 ${leagueName}` });
  await expect(joiner.getByTestId("board-row")).toHaveCount(2);
  await owner.context().close(); await joiner.context().close();
});

test("an open leaderboard updates by itself when your pick settles", async ({ page, request, context }) => {
  await request.delete("/api/dev/replay");
  const board = await context.newPage();
  await board.goto("/leaderboards");
  await board.getByTestId("scope").selectOption("friends"); // just me: easy to read
  await board.getByRole("group", { name: "Period" }).getByRole("button", { name: "Today" }).click();
  const me = board.locator('[data-testid="board-row"][data-self]');
  await expect(me).toBeVisible();
  const before = (await me.textContent())!;
  const graded = (t: string) => Number(/(\d+)\/(\d+) correct/.exec(t)?.[2] ?? -1);

  // Start the game only now: the leadoff pick window is a few seconds at 4x speed.
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed: 4, pregameSec: 3 } });
  const { gameId } = (await res.json()) as { gameId: string };

  await page.goto(`/games/${gameId}`);
  await expect(page.getByTestId("status")).toContainText("Make your call", { timeout: 30_000 });
  await page.locator('[data-outcome="IN_PLAY_OUT"]').click();
  await expect(page.getByTestId("pick-message")).toContainText("Locked in");
  await expect(page.getByRole("region", { name: "Last at-bat" }).locator('[data-testid^="chip-"]')).toBeVisible({ timeout: 90_000 });

  // No reload: the board refreshes from the settlement event.
  await expect.poll(async () => graded((await me.textContent())!), { timeout: 15_000 }).toBe(graded(before) + 1);
  await request.delete("/api/dev/replay");
});
