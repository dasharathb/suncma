import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addPart, type OcrLine, parseReceipt, parseSlip, readAmount } from "../src/receipt.ts";
import { type Harness, start } from "./helpers.ts";

const line = (text: string, confidence = 95): OcrLine => ({ words: text.split(/\s+/).filter(Boolean).map((t) => ({ text: t, confidence })) });

describe("receipt parser", () => {
  test("amounts", () => {
    expect(readAmount(line("Credits In = 12414.00"))).toEqual({ cents: 1241400, confidence: 95 });
    expect(readAmount(line("Total Paid = 9,180.00"))?.cents).toBe(918000);
    expect(readAmount(line("Total Paid = 2445,00"))?.cents).toBe(244500);
    expect(readAmount(line("Total Paid = 47O.00"))).toEqual({ cents: 47000, confidence: 60 });
    expect(readAmount(line("Total Paid = 47000"))!.confidence).toBeLessThan(80); // lost its decimal point
    expect(readAmount(line("Total Paid ="))).toBeNull();
    // Faint points and stray marks, as seen on a photo of a real receipt
    expect(readAmount(line("Credits In : 3327 00"))?.cents).toBe(332700);
    expect(readAmount(line("== Total Paid - 9180. 00 €"))?.cents).toBe(918000);
    expect(readAmount(line("Total Paid = 470.00."))?.cents).toBe(47000);
    expect(readAmount(line("JER $16505.00 | > 7"))?.cents).toBe(1650500);
  });

  test("missing headings and values are flagged, not dropped", () => {
    const r = parseReceipt(["Dailies", "< 1>", "Credits In = 10.00", "Total Paid = 5.00", "~~", "Credits In = 20.00", "Total Paid = #"].map((t) => line(t)));
    expect(r.kind).toBe("dailies");
    expect(r.readings).toHaveLength(2);
    expect(r.readings[1]).toMatchObject({ number: 2, cashIn: { cents: 2000, confidence: 50 }, totalOut: { cents: null, confidence: 0 } });
  });

  describe("a receipt in two photos", () => {
    const part = (...t: string[]) => t.map((x) => line(x));
    const values = (r: any) => r.detected.readings.map((x: any) => [x.number, x.cashIn.cents, x.totalOut.cents]);
    const top = parseReceipt(part("Bookeeping", "< 1>", "Credits In = 10.00", "Total Paid = 5.00", "< 2>", "Credits In = 20.00"));

    test("a machine cut in two is put back together", () => {
      expect(top.readings[1]!.totalOut.cents).toBeNull();
      expect(values(addPart(top, part("Total Paid = 6.00", "< 3>", "Credits In = 30.00", "Total Paid = 7.00")))).toEqual([[1, 1000, 500], [2, 2000, 600], [3, 3000, 700]]);
      expect(values(addPart(top, part("Total Paid = 6.00")))).toEqual([[1, 1000, 500], [2, 2000, 600]]);
    });

    test("overlapping photos don't count a machine twice, and a stray value stays with its own machine", () => {
      const r = addPart(top, part("Total Paid = 5.00", "< 2>", "Credits In = 20.00", "Total Paid = 6.00", "< 3>", "Credits In = 30.00", "Total Paid = 7.00"));
      expect(values(r)).toEqual([[1, 1000, 500], [2, 2000, 600], [3, 3000, 700]]);
    });

    test("machines without a heading are numbered from the next heading, or carry on", () => {
      expect(values(addPart(top, part("Credits In = 20.00", "Total Paid = 6.00", "< 3>", "Credits In = 30.00", "Total Paid = 7.00")))).toEqual([[1, 1000, 500], [2, 2000, 600], [3, 3000, 700]]);
      expect(values(addPart(top, part("Credits In = 30.00", "Total Paid = 7.00")))).toEqual([[1, 1000, 500], [2, 2000, null], [3, 3000, 700]]);
    });

    test("photos that disagree are marked for checking", () => {
      const r = addPart(top, part("< 1>", "Credits In = 11.00", "Total Paid = 5.00"))!;
      expect(r.detected.readings[0]!.cashIn.confidence).toBeLessThan(80);
      expect(r.detected.readings[0]!.totalOut).toEqual({ cents: 500, confidence: 95 });
    });

    test("the bottom may come first, and a photo without totals is refused", () => {
      const bottom = parseReceipt(part("< 3>", "Credits In = 30.00", "Total Paid = 7.00"));
      const r = addPart(bottom, part("Dailies", "by this master unit", "$12.00", "< 1>", "Credits In = 10.00", "Total Paid = 5.00"))!;
      expect(r).toMatchObject({ above: true, detected: { kind: "dailies", printedTotalCents: 1200 } });
      expect(values(r)).toEqual([[1, 1000, 500], [3, 3000, 700]]);
      expect(addPart(top, part("hello"))).toBeNull();
    });
  });

  test("amounts above the first readable heading belong to the machine before it", () => {
    const r = parseReceipt(["Total Paid = 9180.00", "<2>", "Credits In = 20.00", "Total Paid = 6.00"].map((t) => line(t)));
    expect(r.readings.map((x) => [x.number, x.cashIn.cents, x.totalOut.cents])).toEqual([[1, null, 918000], [2, 2000, 600]]);
  });

  test("win slip", () => {
    expect(parseSlip(["NORTHPOINT", "Slip # WS-24060", "Machine 03", "Amount $70.00"].map((t) => line(t))))
      .toEqual({ slipNumber: "WS-24060", machineNumber: 3, amountCents: 7000 });
  });
});

describe("scanning a photo", () => {
  let h: Harness;
  beforeAll(async () => { h = await start(); });
  afterAll(() => h.close());

  test("reads every machine, saves, and replaces the period's machine totals", async () => {
    const photo = await readFile(new URL("fixtures/receipt.jpg", import.meta.url));
    const draft = await h.call("POST", "/scans", photo);
    expect(draft.status).toBe(200);
    const d = draft.body.detected;
    expect(d).toMatchObject({ kind: "bookkeeping", serial: "MGW-06-54702", printedAt: "11-24-2026 09:21", printedTotalCents: 1650500 });
    expect(d.readings.map((r: any) => [r.number, r.cashIn.cents, r.totalOut.cents])).toEqual([
      [1, 1241400, 918000], [2, 332700, 244500], [3, 301300, 47000], [4, 222300, 103500], [5, 72300, 70000], [6, 556700, 239000], [7, 44100, 28500]]);

    const body = {
      kind: "bookkeeping", reportedAt: new Date().toISOString(),
      readings: d.readings.map((r: any) => ({ number: r.number, cashInCents: r.cashIn.cents, totalOutCents: r.totalOut.cents })),
    };
    expect((await h.call("PUT", `/scans/${draft.body.id}`, body)).status).toBe(200);
    expect((await h.call("PUT", `/scans/${draft.body.id}`, body)).body.error.code).toBe("scan_saved");
    const { dashboard } = (await h.call("GET", "/home")).body;
    expect(dashboard.lastScan).toMatchObject({ reference: "PR-024-02", totalInCents: 2770800, totalOutCents: 1650500 });
    expect(dashboard.machines[0]).toMatchObject({ totalInCents: 1241400, totalOutCents: 918000 });
  });

  test("adds the remaining part of a half receipt", async () => {
    const whole = await readFile(new URL("fixtures/receipt.jpg", import.meta.url));
    const { width, height } = await sharp(whole).metadata();
    const cut = (top: number, bottom: number) => sharp(whole)
      .extract({ left: 0, top: Math.round(height * top), width, height: Math.floor(height * (bottom - top)) }).jpeg().toBuffer();
    const draft = await h.call("POST", "/scans", await cut(0, 0.688)); // ends between machine 4's two amounts
    expect(draft.body.detected.readings.at(-1)).toMatchObject({ number: 4, cashIn: { cents: 222300 }, totalOut: { cents: null } });
    const added = await h.call("POST", `/scans/${draft.body.id}/parts`, await cut(0.61, 1)); // starts again inside machine 3
    expect(added.status).toBe(200);
    expect(added.body.above).toBe(false);
    const { readings, printedTotalCents } = added.body.detected;
    expect(readings.map((r: any) => [r.number, r.cashIn.cents, r.totalOut.cents])).toEqual([
      [1, 1241400, 918000], [2, 332700, 244500], [3, 301300, 47000], [4, 222300, 103500], [5, 72300, 70000], [6, 556700, 239000], [7, 44100, 28500]]);
    expect(readings.reduce((s: number, r: any) => s + r.totalOut.cents, 0)).toBe(printedTotalCents);
    const { rows: [stored] } = await h.db.query("SELECT image, detected FROM scans WHERE id = $1", [draft.body.id]);
    const joined = await sharp(stored.image).metadata();
    expect(joined.height / joined.width).toBeCloseTo((height * 1.078) / width, 1);
    expect(stored.detected.readings).toHaveLength(7);

    const blank = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect((await h.call("POST", `/scans/${draft.body.id}/parts`, blank)).body.error.code).toBe("nothing_found");
    expect((await h.call("POST", "/scans/999999/parts", blank)).status).toBe(404);
    const body = { kind: "bookkeeping", reportedAt: new Date().toISOString(), readings: [{ number: 1, cashInCents: 0, totalOutCents: 0 }] };
    expect((await h.call("PUT", `/scans/${draft.body.id}`, body)).status).toBe(200);
    expect((await h.call("POST", `/scans/${draft.body.id}/parts`, blank)).body.error.code).toBe("scan_saved");
  });

  test("starts from a photo of only the top, with no machine in it", async () => {
    const whole = await readFile(new URL("fixtures/receipt.jpg", import.meta.url));
    const { width, height } = await sharp(whole).metadata();
    const cut = (top: number, h: number) => sharp(whole).extract({ left: 0, top, width, height: h }).jpeg().toBuffer();
    const half = Math.round(height * 0.41);
    const draft = await h.call("POST", "/scans", await cut(0, half));
    expect(draft.body.detected).toMatchObject({ readings: [], printedTotalCents: 1650500 });
    const added = await h.call("POST", `/scans/${draft.body.id}/parts`, await cut(half, height - half));
    expect(added.body.detected.readings).toHaveLength(7);
  });

  test("rejects photos that aren't receipts, and keeps nothing", async () => {
    const count = async () => (await h.db.query("SELECT COUNT(*) AS n FROM scans")).rows[0].n;
    const before = await count();
    const picture = (text: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="700" height="500"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="200" font-family="Arial" font-size="40">${text}</text></svg>`)).jpeg().toBuffer();
    for (const text of ["", "Lunch menu soup 12.50"])
      expect((await h.call("POST", "/scans", await picture(text))).body.error?.code, text).toBe("nothing_found");
    expect(await count()).toBe(before);
  });

  test("rejects files that aren't photos", async () => {
    expect((await h.call("POST", "/scans", Buffer.from("hello"))).body.error.code).toBe("bad_image");
  });
});
