import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres", max: 2 });
test.afterAll(async () => { await db.end(); });
const unique = (p: string) => `${p}_${Date.now().toString(36).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;

async function fan(browser: Browser, name: string, opts: Parameters<Browser["newContext"]>[0]): Promise<Page> {
  const page = await (await browser.newContext(opts)).newPage();
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) throw new Error(`CSP blocked something: ${m.text()}`); });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit" }).click();
  const form = page.getByRole("form", { name: "Edit profile" });
  await form.locator('input[name="username"]').fill(name);
  await form.locator('input[name="display_name"]').fill(name.toUpperCase());
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("profile-username")).toContainText(`@${name}`);
  return page;
}
const idOf = async (name: string) => (await db.query(`select id from public.profiles where username = $1`, [name])).rows[0].id as string;

test("security headers on every page", async ({ request }) => {
  const res = await request.get("/");
  const h = res.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-powered-by"]).toBeUndefined();
});

test("admin: fans can't see it; staff moderate reports, suspend, and pause games", async ({ browser }, info) => {
  const opts = info.project.use;
  const regular = await fan(browser, unique("reg"), opts);
  await regular.goto("/admin");
  await expect(regular.getByTestId("admin-denied")).toBeVisible();
  await regular.goto("/more");
  await expect(regular.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(regular.getByTestId("admin-link")).toHaveCount(0);
  // Calling the suspend endpoint directly as a fan is refused by the database check.
  const status = await regular.evaluate(async () => {
    const key = Object.keys(localStorage).find((k) => k.includes("auth-token"))!;
    const token = JSON.parse(localStorage.getItem(key)!).access_token;
    const r = await fetch("/api/admin/suspend", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ userId: "00000000-0000-0000-0000-000000000000", hours: 1, reason: "test" }) });
    return r.status;
  });
  expect(status).toBe(403);

  const staffName = unique("staff"), badName = unique("bad");
  const staff = await fan(browser, staffName, opts);
  await fan(browser, badName, opts);
  await db.query(`insert into public.admins (user_id, role, granted_by) values ($1, 'admin', 'e2e')`, [await idOf(staffName)]);
  const badId = await idOf(badName);
  const rep = (await db.query(`insert into public.user_reports (reporter, reported, reason, details) values ($1, $2, 'username', 'offensive name') returning id`,
    [await idOf(staffName), badId])).rows[0].id;

  await staff.goto("/more");
  await staff.getByTestId("admin-link").click();
  await expect(staff.getByTestId("admin-overview")).toBeVisible();
  expect(Number(await staff.getByTestId("tile-Open reports").textContent())).toBeGreaterThan(0);

  // Reports: reset the offensive name, then mark the report done.
  await staff.getByRole("group", { name: "Admin section" }).getByRole("button", { name: "Reports" }).click();
  const card = staff.locator(`[data-report="${rep}"]`);
  await expect(card).toContainText(badName);
  await card.getByRole("button", { name: "Reset name" }).click();
  await expect(staff.getByTestId("admin-flash")).toHaveText("Name reset.");
  await staff.locator(`[data-report="${rep}"]`).getByRole("button", { name: "Done" }).click();
  await expect(staff.locator(`[data-report="${rep}"]`)).toHaveCount(0);
  const newName = (await db.query(`select username from public.profiles where id = $1`, [badId])).rows[0].username as string;
  expect(newName).toMatch(/^fan_/);

  // Fans: suspend (bans the login with the service key), then lift it.
  await staff.getByRole("group", { name: "Admin section" }).getByRole("button", { name: "Fans" }).click();
  await staff.getByLabel("Find a fan").fill(newName);
  await staff.getByRole("button", { name: "Search" }).click();
  const row = staff.locator(`[data-fan="${newName}"]`);
  await row.getByRole("button", { name: "Suspend 3 days" }).click();
  await expect(staff.getByTestId("admin-flash")).toHaveText("Suspended for 3 days.");
  await expect(row.getByTestId("suspended")).toBeVisible();
  const banned = (await db.query(`select banned_until from auth.users where id = $1`, [badId])).rows[0].banned_until as Date;
  expect(banned.getTime()).toBeGreaterThan(Date.now() + 70 * 3600_000);
  await row.getByRole("button", { name: "Lift suspension" }).click();
  await expect(staff.getByTestId("admin-flash")).toHaveText("Suspension lifted.");
  expect((await db.query(`select banned_until from auth.users where id = $1`, [badId])).rows[0].banned_until).toBeNull();

  // Games: pause and resume picks for a game.
  const g = (await db.query(`select id, official_date::text d from public.games where status not in ('final','cancelled','postponed') order by created_at desc limit 1`)).rows[0];
  test.skip(!g, "no unfinished game in the local database");
  await staff.getByRole("group", { name: "Admin section" }).getByRole("button", { name: "Games" }).click();
  await staff.getByLabel("Date").fill(g.d);
  const game = staff.locator(`[data-game="${g.id}"]`);
  await game.getByRole("button", { name: "Pause picks" }).click();
  await expect(staff.getByTestId("admin-flash")).toHaveText("Picks paused for this game.");
  expect((await db.query(`select paused_reason from public.games where id = $1`, [g.id])).rows[0].paused_reason).toBe("admin");
  await game.getByRole("button", { name: "Resume picks" }).click();
  await expect(staff.getByTestId("admin-flash")).toHaveText("Picks resumed.");
  expect(await staff.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
