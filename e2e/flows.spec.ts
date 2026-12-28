import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";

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

test("correct a row of the report", async () => {
  const box = (label: string) => page.getByLabel(label, { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const line = (name: string) => page.locator("tbody tr", { hasText: name });
  const total = page.locator("tfoot tr");
  await expect(page.locator(".report input")).toHaveCount(0); // nothing is editable before the pencil
  await button("Edit 03 · Orbit").click();
  await expect(page.locator(".report input")).toHaveCount(4);
  await expect(button("Edit 01 · Atlas")).toBeDisabled();
  await box("Remote in, 03 · Orbit").fill("80");
  await box("Remote in from, 03 · Orbit").selectOption({ label: "02 · Nova" });
  await box("Lottery, 03 · Orbit").fill("60");
  await shot(page, "18-editing");
  await expect(total).toContainText("$3,400.00"); // not saved yet
  await button("Save 03 · Orbit").click();
  await expect(page.locator(".report input")).toHaveCount(0);
  await expect(line("02 · Nova")).toContainText("$80.00");
  await expect(total).toContainText("$3,480.00");
  await expect(total).toContainText("$180.00");
  await shot(page, "18-edited");

  await page.reload();
  await button("Edit 03 · Orbit").click();
  await expect(box("Remote in from, 03 · Orbit").locator("option:checked")).toHaveText("02 · Nova");
  await box("Lottery, 03 · Orbit").fill("999");
  await button("Cancel 03 · Orbit").click();
  await expect(total).toContainText("$180.00");
  // Put it back; later flows count on the demo figures.
  await button("Edit 03 · Orbit").click();
  await box("Remote in, 03 · Orbit").fill("");
  await box("Lottery, 03 · Orbit").fill("50");
  await box("Lottery, 03 · Orbit").press("Enter");
  await expect(total).toContainText("$170.00");
  await expect(line("02 · Nova")).toContainText("$35.00");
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

test("a half receipt asks for the rest and joins both parts", async () => {
  const whole = "apps/api/test/fixtures/receipt.jpg";
  const { width, height } = await sharp(whole).metadata();
  const part = async (name: string, top: number, bottom: number) => {
    const buffer = await sharp(whole).extract({ left: 0, top: Math.round(height * top), width, height: Math.floor(height * (bottom - top)) }).jpeg().toBuffer();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload image" }).click();
    await (await chooser).setFiles({ name, mimeType: "image/jpeg", buffer });
  };
  await page.getByRole("button", { name: "Scan next receipt" }).click();
  // Not a receipt: refused, and the camera stays open to try again.
  const wrong = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload image" }).click();
  await (await wrong).setFiles("apps/app/public/icon-512.png");
  await expect(page.getByRole("alert")).toContainText("No receipt was found", { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Scan receipt");
  // Only the heading in the photo: nothing to total yet, but the rest can be added.
  await part("heading.jpg", 0, 0.3);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("No machine totals yet", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Add remaining receipt" })).toBeVisible();
  await page.getByRole("button", { name: "Retake" }).click();
  await part("top.jpg", 0, 0.688);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Receipt detected", { timeout: 30_000 });
  await expect(page.locator(".in-out")).toContainText("$12,095.00");
  await expect(page.getByText("$4,410.00 of it is not in the photo yet")).toBeVisible();
  await shot(page, "34-half");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Add remaining receipt" })).toBeInViewport({ ratio: 1 });
  expect(await page.locator(".card, .in-out .tile").evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth).length)).toBe(0);
  await page.locator(".in-out").scrollIntoViewIfNeeded();
  await shot(page, "34-half-phone");
  await page.setViewportSize({ width: 1440, height: 960 });
  // A correction made before adding the rest must survive it.
  await page.getByRole("button", { name: "Continue to review" }).click();
  await page.getByLabel("Credits in (money in), machine 1").fill("12000");
  await page.getByRole("button", { name: "Add remaining receipt" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add remaining receipt");
  await shot(page, "35-add");
  await part("bottom.jpg", 0.61, 1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Review extracted data", { timeout: 30_000 });
  await expect(page.locator(".edit tbody tr")).toHaveCount(7);
  await expect(page.getByLabel("Credits in (money in), machine 1")).toHaveValue("$12,000.00");
  await expect(page.locator(".edit tfoot")).toContainText("$16,505.00");
  await expect(page.locator(".scan-photo img")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Add remaining receipt" })).toBeVisible(); // a third part can still be added
  await shot(page, "36-joined");
  await page.getByRole("button", { name: "Confirm & save" }).click();
  await expect(page.getByText("PR-024-03")).toBeVisible();
});

test("the camera fills the screen with its buttons in view", async () => {
  for (const [name, width, height] of [["laptop", 1366, 768], ["phone", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/scanner");
    const finder = (await page.locator(".finder").boundingBox())!;
    if (name === "phone") expect(finder).toEqual({ x: 0, y: 0, width, height });
    else expect(finder.height).toBeGreaterThan(height * 0.8);
    for (const button of ["Capture receipt", "Upload image"]) await expect(page.getByRole("button", { name: button })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), name).toBeLessThanOrEqual(0);
    await shot(page, `37-capture-${name}`);
  }
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".huge")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 960 });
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
  await page.getByRole("button", { name: "Close" }).click(); // the scanner covers the bottom bar on phones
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
