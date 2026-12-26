import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type OcrLine, parseReceipt, parseSlip, readAmount } from "../src/receipt.ts";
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
  });

  test("missing headings and values are flagged, not dropped", () => {
    const r = parseReceipt(["Dailies", "< 1>", "Credits In = 10.00", "Total Paid = 5.00", "~~", "Credits In = 20.00", "Total Paid = #"].map((t) => line(t)));
    expect(r.kind).toBe("dailies");
    expect(r.readings).toHaveLength(2);
    expect(r.readings[1]).toMatchObject({ number: 2, cashIn: { cents: 2000, confidence: 50 }, totalOut: { cents: null, confidence: 0 } });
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

  test("rejects files that aren't photos", async () => {
    expect((await h.call("POST", "/scans", Buffer.from("hello"))).body.error.code).toBe("bad_image");
  });
});
