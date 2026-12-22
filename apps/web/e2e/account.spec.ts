import { expect, test, type Page } from "@playwright/test";

// One replay at a time: stop games left running by earlier tests.
test.beforeEach(async ({ request }) => { await request.delete("/api/dev/replay"); });

const MAILPIT = "http://127.0.0.1:54324";

async function codeFor(email: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const list = (await r.json()) as { messages?: Array<{ ID: string }> };
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string };
      const code = /\b(\d{6})\b/.exec(msg.Text)?.[1];
      if (code) return code;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error(`no code emailed to ${email}`);
}

const userId = (page: Page) =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.endsWith("-auth-token"));
    return key ? (JSON.parse(localStorage.getItem(key)!) as { user: { id: string } }).user.id : null;
  });

test("home shows today / week / season / total points", async ({ page }) => {
  await page.goto("/");
  const strip = page.getByTestId("points-strip");
  await expect(strip).toBeVisible();
  for (const l of ["Today", "Week", "Season", "Total"]) await expect(strip).toContainText(l);
});

test("profile shows points, record and 'not enough data' for a new guest", async ({ page }) => {
  await page.goto("/profile");
  await expect(page.getByTestId("profile-name")).toBeVisible();
  await expect(page.getByTestId("save-progress")).toBeVisible();
  await expect(page.getByTestId("points-all-time")).toHaveText("0");
  await expect(page.getByTestId("accuracy")).toHaveText("—");
  await expect(page.getByTestId("accuracy-note")).toContainText("Not enough data");
  // Profile is one tap from More in the bottom nav.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /More/ }).click();
  await expect(page.getByRole("link", { name: /My profile/ })).toBeVisible();
});

test("set a username and favorite team; server rejects a bad one", async ({ page }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit" }).click();
  const form = page.getByRole("form", { name: "Edit profile" });
  await form.locator('input[name="username"]').fill("admin");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("profile-error")).toContainText("reserved");

  const name = `e2e_${Date.now().toString(36).slice(-8)}`;
  await form.locator('input[name="username"]').fill(name);
  await form.locator('input[name="display_name"]').fill("Braves Faithful");
  await form.locator('select[name="favorite_team"]').selectOption({ label: "Atlanta Braves" });
  await form.getByRole("button", { name: "red" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("profile-username")).toHaveText(`@${name} · ATL fan`);
  await expect(page.getByTestId("profile-name")).toHaveText("Braves Faithful");
});

test("guest makes a pick, then saves progress by email code: same account, pick and stats kept", async ({ page, request }) => {
  // Speed 4: a fast replay can throw the first pitch before the tap lands (the server rightly refuses it).
  const res = await request.post("/api/dev/replay", { data: { gamePk: "776258", speed: 4, pregameSec: 3 } });
  const { gameId } = (await res.json()) as { gameId: string };
  await page.goto(`/games/${gameId}`);
  await expect(page.getByTestId("status")).toContainText("Make your call", { timeout: 30_000 });
  await page.locator('[data-outcome="IN_PLAY_OUT"]').click();
  await expect(page.getByTestId("pick-message")).toContainText("Locked in");
  const guestId = await userId(page);
  expect(guestId).toBeTruthy();

  // Wait for it to settle so stats exist.
  await expect(page.getByRole("region", { name: "Last at-bat" }).locator('[data-testid^="chip-"]')).toBeVisible({ timeout: 90_000 });

  await page.goto("/account");
  await expect(page.getByTestId("account-status")).toHaveText("You're playing as a guest");
  const email = `e2e${Date.now()}@example.test`;
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Save my progress" }).click();
  await expect(page.getByTestId("account-message")).toContainText("6-digit code");
  await page.getByLabel("6-digit code").fill(await codeFor(email));
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("account-message")).toContainText("Saved!");
  await expect(page.getByTestId("account-status")).toHaveText("Signed in");
  expect(await userId(page)).toBe(guestId);

  await page.goto("/history");
  const row = page.getByTestId("history-row").first();
  await expect(row).toBeVisible();
  await expect(row).toContainText("In-Play Out");
  expect(["won", "lost", "void", "late"]).toContain(await row.getAttribute("data-status"));

  await page.goto("/profile");
  await expect(page.getByTestId("save-progress")).toHaveCount(0);
  await expect(page.getByTestId("record-line")).toContainText("of 1 graded");

  // Sign out → new guest; sign back in by code → the same account again.
  await page.goto("/account");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByTestId("account-status")).toHaveText("You're playing as a guest");
  expect(await userId(page)).not.toBe(guestId);
  await page.getByRole("button", { name: "Already saved an account? Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await expect(page.getByTestId("account-message")).toContainText("6-digit code");
  // Use the newest email (the sign-in code), not the earlier upgrade code.
  await new Promise((r) => setTimeout(r, 1000));
  const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}" subject:"sign-in"`)}`);
  const id = ((await r.json()) as { messages: Array<{ ID: string }> }).messages[0]!.ID;
  const text = ((await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as { Text: string }).Text;
  await page.getByLabel("6-digit code").fill(/\b(\d{6})\b/.exec(text)![1]!);
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("account-status")).toHaveText("Signed in");
  expect(await userId(page)).toBe(guestId);
});

test("delete account: profile anonymized, login blocked, device becomes a new guest", async ({ page }) => {
  await page.goto("/account");
  const email = `del${Date.now()}@example.test`;
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Save my progress" }).click();
  await page.getByLabel("6-digit code").fill(await codeFor(email));
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("account-status")).toHaveText("Signed in");
  const id = await userId(page);

  await page.getByText("Delete account").click();
  const btn = page.getByRole("button", { name: "Delete my account" });
  await expect(btn).toBeDisabled();
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await btn.click();
  await expect(page.getByTestId("account-message")).toContainText("deleted");
  await expect(page.getByTestId("account-status")).toHaveText("You're playing as a guest");
  expect(await userId(page)).not.toBe(id);

  // The old email can no longer sign in.
  await page.getByRole("button", { name: "Already saved an account? Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await expect(page.getByTestId("account-message")).toContainText("No account with that email");
});

test("pages fit a phone screen without sideways scrolling", async ({ page }) => {
  for (const path of ["/profile", "/account", "/history", "/leaderboards", "/friends", "/leagues", "/more"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});
