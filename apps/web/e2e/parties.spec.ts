import { expect, test, type Browser, type Page } from "@playwright/test";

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

test.beforeEach(async ({ request }) => { await request.delete("/api/dev/replay"); });

test("watch party: start from a game, join by link, live chat, filter, reactions, host mute", async ({ browser, request }, info) => {
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed: 4, pregameSec: 120 } });
  const { gameId } = (await res.json()) as { gameId: string };
  const hostName = unique("hst"), guestName = unique("gst");
  const host = await fan(browser, hostName, info.project.use);
  const guest = await fan(browser, guestName, info.project.use);

  await host.goto(`/games/${gameId}`);
  await host.getByTestId("start-party").click();
  await expect(host.getByTestId("party-name")).toContainText("watch party");
  const code = (await host.getByTestId("party-code").textContent())!.trim();

  await guest.goto(`/parties/join/${code}`);
  await guest.getByRole("button", { name: "Join party" }).click();
  await expect(guest.getByTestId("party-name")).toContainText("watch party");

  // Live both ways, no reloads.
  await expect(host.getByTestId("chat")).toContainText(`${guestName.toUpperCase()} joined.`);
  await guest.getByLabel("Message").fill("Lets go Braves");
  await guest.getByRole("button", { name: "Send" }).click();
  await expect(host.getByTestId("chat-message").filter({ hasText: "Lets go Braves" })).toBeVisible();
  await host.getByLabel("Message").fill("what a shit call");
  await host.getByRole("button", { name: "Send" }).click();
  await expect(guest.getByTestId("chat")).toContainText("what a **** call");
  await guest.getByLabel("Message").fill("free picks at bit.ly/x");
  await guest.getByRole("button", { name: "Send" }).click();
  await expect(guest.getByTestId("party-message")).toHaveText("Links aren't allowed in chat.");

  // React to the host's message.
  await guest.getByTestId("chat-message").filter({ hasText: "what a **** call" }).getByRole("button", { name: "what a **** call" }).click();
  await guest.getByRole("button", { name: "React 🔥" }).click();
  await expect(guest.getByRole("button", { name: "React 🔥" })).toHaveAttribute("aria-pressed", "true");

  // Host mutes the guest.
  await host.getByRole("group", { name: "Party section" }).getByRole("button", { name: "People" }).click();
  await host.getByTestId("party-members").getByRole("listitem").filter({ hasText: guestName.toUpperCase() }).getByRole("button", { name: "Mute 10m" }).click();
  await expect(host.getByTestId("party-message")).toContainText("muted for 10 minutes");
  await guest.reload();
  await expect(guest.getByTestId("chat-closed")).toHaveText("The host muted you for a few minutes.");

  // The party shows up in the guest's list; no horizontal scrolling.
  await guest.goto("/parties");
  await expect(guest.getByTestId("my-parties")).toContainText("watch party");
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await host.context().close(); await guest.context().close();
  await request.delete("/api/dev/replay");
});

test("party picks are revealed at lock; standings; the winner shares a CALLED IT card", async ({ browser, request }, info) => {
  const host = await fan(browser, unique("pkh"), info.project.use);
  const guest = await fan(browser, unique("pkg"), info.project.use);
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed: 4, pregameSec: 20 } });
  const { gameId } = (await res.json()) as { gameId: string };

  await host.goto(`/games/${gameId}`);
  await host.getByTestId("start-party").click();
  const code = (await host.getByTestId("party-code").textContent())!.trim();
  const partyUrl = host.url();
  await guest.goto(`/parties/join/${code}`);
  await guest.getByRole("button", { name: "Join party" }).click();
  await expect(guest.getByTestId("party-name")).toBeVisible();

  await host.goto(`/games/${gameId}`);
  await guest.goto(`/games/${gameId}`);
  await expect(host.getByTestId("status")).toContainText("Make your call", { timeout: 40_000 });
  await host.locator('[data-outcome="IN_PLAY_OUT"]').click(); // the leadoff man grounds out in this game
  await guest.locator('[data-outcome="STRIKEOUT"]').click();
  await expect(host.getByTestId("pick-message")).toContainText("Locked in");
  await expect(guest.getByTestId("pick-message")).toContainText("Locked in");

  await guest.goto(partyUrl);
  await guest.getByRole("group", { name: "Party section" }).getByRole("button", { name: "Picks" }).click();
  const now = guest.getByTestId("party-picks");
  if (((await now.count()) > 0) && (await guest.getByTestId("party-picks-heading").textContent())?.includes("Revealed at the first pitch")) {
    await expect(now.getByTestId("pick-row").filter({ hasNotText: "(you)" }).getByTestId("pick-cell")).toHaveText("Picked 🤫"); // still open: hidden
  }
  // After the result: the leadoff at-bat, everyone's pick revealed, the host marked right.
  const last = guest.getByTestId("party-last");
  await expect(guest.getByTestId("party-last-heading")).toContainText("Jurickson Profar", { timeout: 90_000 });
  await expect(guest.getByTestId("party-last-heading")).toContainText("In-play out: 1 of 2 called it");
  await expect(last.getByTestId("pick-row").filter({ hasNotText: "(you)" }).getByTestId("pick-cell")).toHaveText("✓ In-play out");
  await expect(last.getByTestId("pick-row").filter({ hasText: "(you)" }).getByTestId("pick-cell")).toHaveText("Strikeout");

  await guest.getByRole("group", { name: "Party section" }).getByRole("button", { name: "Board" }).click();
  const top = guest.getByTestId("party-board").getByRole("listitem").first();
  await expect(top).not.toContainText("(you)");
  await expect(top).toContainText("1/1 correct");

  // Winner shares the call: a real PNG card, and a public page with a preview image.
  await host.reload();
  const card = host.waitForResponse((r) => r.url().includes("/api/card/") && r.url().includes("size=story"));
  await host.getByTestId("share-call").click();
  const resp = await card;
  expect(resp.status()).toBe(200);
  expect(resp.headers()["content-type"]).toContain("image/png");
  const id = /\/api\/card\/([a-z2-9]{10})/.exec(resp.url())![1];
  const viewer = await browser.newContext(info.project.use);
  const pub = await viewer.newPage();
  await pub.goto(`/s/${id}`);
  await expect(pub.getByTestId("card-image")).toBeVisible();
  expect(await pub.getByTestId("card-image").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1080);
  expect(await pub.locator('meta[property="og:image"]').getAttribute("content")).toContain(`/api/card/${id}?size=x`);
  await expect(pub).toHaveTitle(/CALLED IT\./);
  await viewer.close(); await host.context().close(); await guest.context().close();
  await request.delete("/api/dev/replay");
});

test("notifications: live bell, center, settings that stick", async ({ browser }, info) => {
  const aName = unique("nta"), bName = unique("ntb");
  const a = await fan(browser, aName, info.project.use);
  const b = await fan(browser, bName, info.project.use);
  await a.goto("/");
  await expect(a.getByTestId("bell")).toBeVisible();
  await expect(a.getByTestId("unread")).toHaveCount(0);

  await b.goto("/friends");
  await b.getByLabel("Find fans by username or name").fill(aName);
  await b.getByTestId("search-results").getByRole("listitem").filter({ hasText: aName }).getByRole("button", { name: "Add" }).click();
  await expect(a.getByTestId("unread")).toHaveText("1"); // arrives live

  await a.getByTestId("bell").click();
  await expect(a.getByTestId("notifications")).toContainText("New friend request");
  await expect(a.getByTestId("notifications")).toContainText(`${bName.toUpperCase()} wants to be friends.`);
  await expect(a.getByTestId("unread")).toHaveCount(0);
  await a.getByTestId("notifications").getByRole("link").first().click();
  await expect(a).toHaveURL(/\/friends$/);

  await a.goto("/settings/notifications");
  await expect(a.getByTestId("push-note")).toHaveText("Push notifications aren't set up on this server yet.");
  const box = a.getByLabel("Friend requests: in app");
  await expect(box).toBeChecked();
  await box.uncheck();
  await a.reload();
  await expect(a.getByLabel("Friend requests: in app")).not.toBeChecked();
  expect(await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await a.context().close(); await b.context().close();
});
