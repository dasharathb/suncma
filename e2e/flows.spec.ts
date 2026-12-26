import { expect, type Page, test } from "@playwright/test";

// Run with SHOTS=<folder> to also save a picture of every screen.
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) { await page.waitForTimeout(150); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); }
};
const row = (page: Page, label: string) => page.locator(".row", { hasText: label });
const nav = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();

let page: Page;
const problems: string[] = [];
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
});
test.afterAll(async () => { expect(problems).toEqual([]); await page.close(); });

test("sign in and see the dashboard", async () => {
  await page.goto("/");
  await page.getByLabel("Username").fill("jd");
  await page.getByLabel("Password").fill("wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("don't match");
  await shot(page, "00-login");
  await page.getByLabel("Password").fill("suncma-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".huge")).toHaveText("$1,620.00");
  await expect(page.locator(".large")).toHaveText("$1,260.00");
  await shot(page, "01-dashboard");
});

test("dashboard dialogs", async () => {
  await page.getByRole("button", { name: /03 · Orbit/ }).click();
  await expect(row(page, "Current check-in")).toContainText("Avery Morgan");
  await shot(page, "02-machine");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "View in-store tickets" }).click();
  await expect(row(page, "In-store total")).toContainText("$380.00");
  await shot(page, "03-in-store");
  await page.getByRole("button", { name: "R-0072" }).click();
  await expect(page.locator(".paper")).toContainText("Total debit$70.00");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).last().click();

  await page.getByRole("button", { name: "Scan report" }).click();
  await expect(row(page, "Total out")).toContainText("$1,630.00");
  await shot(page, "06-report");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Adjust drawer" }).click();
  await page.getByLabel("Amount").fill("100");
  await page.getByLabel("Reason").fill("Additional change for counter");
  await expect(row(page, "Drawer after adjustment")).toContainText("$1,720.00");
  await shot(page, "04-adjust");
  await page.getByRole("button", { name: "Save adjustment" }).click();
  await expect(page.locator(".huge")).toHaveText("$1,720.00");
});

test("register a player", async () => {
  await nav(page, "Players");
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await shot(page, "07-players");
  await page.getByRole("link", { name: "Register player" }).click();
  await page.getByLabel("Phone number").fill("(202) 555-0116");
  await page.getByLabel("First name").fill("Casey");
  await page.getByLabel("Last name").fill("Rivera");
  await page.getByLabel("Email (optional)").fill("casey.rivera@example.test");
  await shot(page, "08-register");
  await page.getByRole("button", { name: "Create player" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Casey Rivera");
  await expect(page.locator(".wallet")).toContainText("SC-1046");
  await shot(page, "20-new-card");
});

test("win slip to wallet, split debit with PIN, then reverse", async () => {
  await nav(page, "Win Slips");
  await shot(page, "13-slips");
  await page.getByRole("button", { name: "Review WS-24058" }).click();
  await page.getByRole("button", { name: "Assign to player" }).click();
  await page.getByLabel("Search players").fill("casey");
  await page.locator(".picker-pop li button", { hasText: "Casey Rivera" }).click();
  await shot(page, "14-review-slip");
  await page.getByRole("button", { name: "Continue to credit" }).click();
  await expect(page.getByLabel("Credit amount")).toHaveValue("$90.00");
  await expect(row(page, "Balance after posting")).toContainText("$90.00");
  await shot(page, "10-credit");
  await page.getByRole("button", { name: "Post credit" }).click();
  await expect(page.locator(".wallet-amount")).toHaveText("$90.00");
  await shot(page, "09-card");

  await page.getByRole("link", { name: "Debit wallet" }).click();
  await page.getByLabel("Lottery").fill("50");
  await page.getByLabel("In-store").fill("60");
  await expect(page.getByText("$20.00 more than the wallet holds")).toBeVisible();
  await expect(page.getByRole("button", { name: "Review debit" })).toBeDisabled();
  await page.getByLabel("In-store").fill("20");
  await page.getByLabel("Note (optional)").fill("Split redemption at front counter");
  await shot(page, "11-debit");
  await page.getByRole("button", { name: "Review debit" }).click();
  for (const d of "1111") await page.locator(".keypad").getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Approve & post" }).click();
  await expect(page.getByRole("alert")).toContainText("PIN is not right");
  await page.keyboard.type("2468");
  await shot(page, "12-pin");
  await page.getByRole("button", { name: "Approve & post" }).click();
  await expect(page.getByRole("status").first()).toContainText("Casey Rivera’s wallet balance is $20.00");
  await shot(page, "15-activity");

  await page.locator("tr.hl").getByRole("button", { name: /Receipt/ }).click();
  await expect(page.locator(".paper")).toContainText("Lottery$50.00");
  await shot(page, "16-receipt");
  await page.getByRole("button", { name: "Reverse transaction" }).click();
  await page.getByLabel("Reason").fill("Incorrect redemption allocation");
  await expect(row(page, "Balance after reversal")).toContainText("$90.00");
  await shot(page, "17-reverse");
  await page.getByRole("button", { name: "Confirm reversal" }).click();
  await expect(page.getByRole("status").first()).toContainText("Reversal posted · Casey Rivera’s wallet balance is $90.00");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Reversed", { exact: true })).toHaveCount(1);
  await shot(page, "21-reversed");
});

test("bookkeeping report and CSV", async () => {
  await nav(page, "Reports");
  const total = page.locator("tfoot tr");
  await expect(total).toContainText("$3,400.00");
  await expect(total).toContainText("$1,630.00");
  await shot(page, "18-bookkeeping");
  await page.getByRole("button", { name: "Print / export" }).click();
  await expect(page.locator(".paper")).toContainText("$170.00 / $90.00 / $60.00");
  await shot(page, "19-preview");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export CSV" }).click()]);
  const text = Buffer.concat(await (await download.createReadStream()).toArray()).toString();
  expect(text).toContain('"Total",3400.00,0.00,0.00,3400.00,1630.00,170.00,90.00,60.00,240.00');
  if (process.env.SHOTS) await page.pdf({ path: `${process.env.SHOTS}/print.pdf` });
  await page.keyboard.press("Escape");
});

test("scan a receipt, correct it and save", async () => {
  await nav(page, "Scanner");
  await shot(page, "30-scan");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload image" }).click();
  await (await chooser).setFiles("apps/api/test/fixtures/receipt.jpg");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Receipt detected", { timeout: 30_000 });
  await expect(page.locator(".in-out")).toContainText("$27,708.00");
  await shot(page, "31-detected");
  await page.getByRole("button", { name: "Continue to review" }).click();
  const cell = page.getByLabel("Total paid (money out), machine 6");
  await cell.fill("2000");
  await expect(page.getByText("The receipt prints $16,505.00")).toBeVisible();
  await shot(page, "32-review");
  await cell.fill("2390");
  await expect(page.getByText("The receipt prints $16,505.00")).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm & save" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Saved to Bookkeeping");
  await expect(page.getByText("PR-024-02")).toBeVisible();
  await shot(page, "33-saved");
});

test("tablet and phone layouts don't overflow", async () => {
  for (const [name, width, height] of [["tablet", 800, 1280], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ["/", "/players", "/players/1", "/credit?player=2", "/debit?player=2", "/slips", "/activity", "/reports", "/scanner"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} on ${name}`).toBeLessThanOrEqual(0);
      // Row actions must be reachable without scrolling sideways; only the wide report table may scroll.
      const clipped = await page.locator(".table-wrap:not(:has(.report))").evaluateAll((all) => all.filter((t) => t.scrollWidth > t.clientWidth).length);
      expect(clipped, `${path} on ${name}`).toBe(0);
      await shot(page, `${name}${path.replace(/[/?=]/g, "-")}`);
    }
  }
  await page.getByRole("button", { name: "More" }).click();
  await shot(page, "phone-more");
  await nav(page, "Reports");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bookkeeping");
  await page.setViewportSize({ width: 1440, height: 960 });
});

test("close the period and open the next one", async () => {
  await nav(page, "Home");
  await page.getByRole("button", { name: "Close period" }).click();
  await page.getByLabel("Counted cash").fill("1720");
  await expect(page.getByLabel("Variance")).toHaveText("$0.00");
  await shot(page, "05-close");
  await page.getByRole("button", { name: "Confirm close" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Period closed");
  await expect(row(page, "Total carried forward")).toContainText("$360.00");
  await shot(page, "22-closed");
  await page.getByRole("button", { name: "Open period" }).click();
  await expect(page.locator(".huge")).toHaveText("$1,720.00");
  await expect(page.locator(".sub").first()).toContainText("P-025");
});
