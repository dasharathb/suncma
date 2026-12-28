import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { rows } from "../src/db.ts";
import { type Harness, key, owedMatches, split, start } from "./helpers.ts";

let h: Harness;
beforeEach(async () => { h = await start(); });
afterEach(async () => { expect(await owedMatches(h.db)).toBe(true); await h.close(); });

const PIN = "2468";
const home = async () => (await h.call("GET", "/home")).body.dashboard;
const playerBy = async (name: string) => (await h.call("GET", `/players?q=${name}`)).body[0];

describe("demo data matches the screen designs", () => {
  test("dashboard", async () => {
    expect(await home()).toMatchObject({
      period: { code: "P-024" }, drawerCents: 162000, openingFloatCents: 180000, adjustmentsCents: 20000,
      previousLiabilityCents: 12000, currentLiabilityCents: 24000, winSlipsCents: 94000, redeemedCents: 70000,
      redemptions: { in_store: 38000, lottery: 17000, gift_card: 9000, replay: 6000 },
      lastScan: { reference: "PR-024-01", machines: 9, totalInCents: 340000, totalOutCents: 163000 },
    });
  });

  test("players, activity and in-store tickets", async () => {
    const players = (await h.call("GET", "/players")).body;
    expect(players.map((p: any) => [p.cardNumber, p.balanceCents])).toEqual([["SC-1042", 0], ["SC-1043", 15500], ["SC-1044", 3000], ["SC-1045", 2000]]);
    const inStore = (await h.call("GET", "/redemptions/in-store")).body;
    expect(inStore.map((r: any) => [r.receipt, r.slip, r.amountCents])).toEqual([
      ["R-0072", "WS-24057", 2000], ["R-0069", "WS-24056", 4500], ["R-0065", "WS-24053", 15500], ["R-0051", "WS-24029", 16000]]);
    const activity = (await h.call("GET", "/activity")).body;
    expect(activity.transactions[0]).toMatchObject({ receipt: "R-0072", type: "Split debit", amountCents: -7000, balanceAfterCents: 0 });
  });

  test("report corrections", async () => {
    const range = { type: "bookkeeping", from: (await h.call("GET", "/me")).body.period.openedAt, to: new Date(Date.now() + 60_000).toISOString() };
    const report = async (type = "bookkeeping") => (await h.call("GET", `/reports/bookkeeping?type=${type}&from=${range.from}&to=${range.to}`)).body;
    const before = await report();
    const [atlas, nova, orbit] = before.rows;
    const save = (body: object, call = h.call) => call("PUT", "/reports/bookkeeping", { ...range, ...body });
    const edit = (machineId: number, field: string, was: number, now: number, remoteFromId?: number | null, call = h.call) =>
      save({ machineId, was: { [field]: was }, now: { [field]: now }, remoteFromId }, call);
    const now = async (i: number) => (await report()).rows[i];

    expect((await edit(atlas.machineId, "lottery", atlas.lottery, 1234)).status).toBe(200);
    expect((await edit(atlas.machineId, "giftCard", atlas.giftCard, 500)).status).toBe(200);
    expect(await now(0)).toMatchObject({ lottery: 1234, giftCard: 500 });
    expect((await edit(atlas.machineId, "lottery", atlas.lottery, 1)).body.error.code).toBe("figure_changed");

    // The remote in shows up as the chosen machine's replay, replacing the wallet figure, and adds up over machines.
    expect(nova.replay).toBeGreaterThan(0);
    await edit(atlas.machineId, "remoteIn", 0, 5000, nova.machineId);
    expect(await now(0)).toMatchObject({ remoteIn: 5000, totalIn: atlas.totalIn + 5000, remoteFromId: nova.machineId });
    expect((await now(1)).replay).toBe(5000);
    await edit(orbit.machineId, "remoteIn", 0, 2000, nova.machineId);
    expect((await now(1)).replay).toBe(7000);
    // A row is saved whole or not at all, and changing something else leaves the link alone.
    const stale = await save({ machineId: orbit.machineId, was: { giftCard: orbit.giftCard, lottery: 1 }, now: { giftCard: 900, lottery: 2 } });
    expect(stale.body.error.code).toBe("figure_changed");
    expect((await now(2)).giftCard).toBe(orbit.giftCard);
    await save({ machineId: orbit.machineId, was: { giftCard: orbit.giftCard, lottery: orbit.lottery }, now: { giftCard: 900, lottery: 800 } });
    expect(await now(2)).toMatchObject({ giftCard: 900, lottery: 800, remoteIn: 2000, remoteFromId: nova.machineId });
    // Choosing another machine moves it; clearing everything brings the wallet figure back.
    await edit(orbit.machineId, "remoteIn", 2000, 2000, orbit.machineId);
    expect([(await now(1)).replay, (await now(2)).replay]).toEqual([5000, 2000]);
    await edit(atlas.machineId, "remoteIn", 5000, 0, null);
    expect(await now(0)).toMatchObject({ remoteIn: 0, remoteFromId: null });
    expect((await now(1)).replay).toBe(nova.replay);
    await edit(nova.machineId, "replay", nova.replay, 100);
    expect((await now(1)).replay).toBe(100);

    const after = await report();
    expect(after.total.lottery).toBe(before.total.lottery - atlas.lottery + 1234 - orbit.lottery + 800);
    expect((await report("dailies")).rows[0].giftCard).toBe(atlas.giftCard);
    expect(await owedMatches(h.db)).toBe(true);
    expect((await edit(atlas.machineId, "lottery", 1234, 0, null, await h.as("sam"))).status).toBe(403);
    expect((await edit(999999, "lottery", 0, 5)).status).toBe(404);
    expect((await edit(atlas.machineId, "remoteIn", 0, 5, 999999)).status).toBe(404);
    expect((await now(0)).remoteIn).toBe(0); // the failed edit left nothing behind
  });

  test("bookkeeping totals", async () => {
    const me = (await h.call("GET", "/me")).body;
    const { rows: list, total } = (await h.call("GET", `/reports/bookkeeping?from=${me.period.openedAt}&to=${new Date().toISOString()}`)).body;
    expect(list).toHaveLength(9);
    expect(total).toMatchObject({ cashIn: 340000, totalIn: 340000, totalOut: 163000, lottery: 17000, giftCard: 9000, inStore: 38000, replay: 6000, notRedeemed: 24000 });
    expect(list[2]).toMatchObject({ machine: "03 · Orbit", cashIn: 46000, totalOut: 28000, lottery: 5000, inStore: 2000, notRedeemed: 0 });
  });
});

describe("win slip to wallet to redemption", () => {
  test("credit, split debit, then reverse", async () => {
    const casey = (await h.call("POST", "/players", { phone: "(202) 555-0116", firstName: "Casey", lastName: "Rivera", email: "", password: "" })).body;
    expect(casey).toMatchObject({ cardNumber: "SC-1046", balanceCents: 0, email: null, recent: [] });

    const credit = await h.call("POST", "/wallet/credits", { source: "win_slip", playerId: casey.id, slipNumber: "ws-24058", idempotencyKey: key() });
    expect(credit.body).toMatchObject({ type: "Win slip credit", amountCents: 9000, balanceAfterCents: 9000 });
    const again = await h.call("POST", "/wallet/credits", { source: "win_slip", playerId: casey.id, slipNumber: "WS-24058", idempotencyKey: key() });
    expect(again).toMatchObject({ status: 409, body: { error: { code: "slip_used" } } });

    const debit = await h.call("POST", "/wallet/debits", { playerId: casey.id, pin: PIN, allocation: split({ lottery: 5000, in_store: 2000 }), idempotencyKey: key() });
    expect(debit.body).toMatchObject({ type: "Split debit", amountCents: -7000, balanceAfterCents: 2000, allocation: { lottery: 5000, in_store: 2000 } });
    expect(await home()).toMatchObject({ drawerCents: 160000, redeemedCents: 77000, currentLiabilityCents: 17000 });

    expect((await h.call("POST", `/transactions/${credit.body.id}/reverse`, { reason: "Wrong player", idempotencyKey: key() })).body.error.code).toBe("credit_spent");
    const undo = await h.call("POST", `/transactions/${debit.body.id}/reverse`, { reason: "Incorrect allocation", idempotencyKey: key() });
    expect(undo.body).toMatchObject({ type: `Reversal of ${debit.body.receipt}`, amountCents: 7000, balanceAfterCents: 9000 });
    expect((await h.call("GET", `/transactions/${debit.body.id}`)).body.status).toBe("reversed");
    expect((await h.call("POST", `/transactions/${debit.body.id}/reverse`, { reason: "Again", idempotencyKey: key() })).status).toBe(409);
    expect(await home()).toMatchObject({ drawerCents: 162000, redeemedCents: 70000, currentLiabilityCents: 24000 });
    expect((await h.call("GET", "/redemptions/in-store")).body).toHaveLength(4);

    // With the debit undone the credit can go too, which frees the slip for someone else.
    await h.call("POST", `/transactions/${credit.body.id}/reverse`, { reason: "Wrong player", idempotencyKey: key() });
    const slip = (await h.call("GET", "/win-slips?q=WS-24058")).body[0];
    expect(slip).toMatchObject({ status: "unassigned", player: null });
    const jordan = await playerBy("Jordan");
    expect((await h.call("POST", "/wallet/credits", { source: "win_slip", playerId: jordan.id, slipNumber: "WS-24058", idempotencyKey: key() })).status).toBe(200);
  });

  test("a debit can't exceed the wallet or the drawer", async () => {
    const jordan = await playerBy("Jordan");
    const over = await h.call("POST", "/wallet/debits", { playerId: jordan.id, pin: PIN, allocation: split({ replay: 15501 }), idempotencyKey: key() });
    expect(over.body.error.code).toBe("insufficient_balance");
    await h.call("POST", "/drawer/adjustments", { type: "remove", amountCents: 161000, reason: "Bank drop", idempotencyKey: key() });
    const cash = await h.call("POST", "/wallet/debits", { playerId: jordan.id, pin: PIN, allocation: split({ in_store: 1001 }), idempotencyKey: key() });
    expect(cash.body.error.code).toBe("insufficient_drawer");
  });

  test("a repeated or simultaneous request posts once", async () => {
    const jordan = await playerBy("Jordan");
    const body = { playerId: jordan.id, pin: PIN, allocation: split({ replay: 1000 }), idempotencyKey: key() };
    const results = await Promise.all([1, 2, 3].map(() => h.call("POST", "/wallet/debits", body)));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect((await playerBy("Jordan")).balanceCents).toBe(14500);
    // Two different requests racing for the same money: only one can win.
    const race = await Promise.all([1, 2].map(() =>
      h.call("POST", "/wallet/debits", { ...body, allocation: split({ replay: 14500 }), idempotencyKey: key() })));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await playerBy("Jordan")).balanceCents).toBe(0);
  });

  test("a debit draws on several credits, newest first", async () => {
    const jordan = await playerBy("Jordan"); // $120.00 from this period, $35.00 from the last
    await h.call("POST", "/wallet/debits", { playerId: jordan.id, pin: PIN, allocation: split({ lottery: 13000 }), idempotencyKey: key() });
    expect(await home()).toMatchObject({ previousLiabilityCents: 11000, currentLiabilityCents: 12000 });
  });

  test("the ledger can't be edited", async () => {
    await expect(rows(h.db, "UPDATE wallet_transactions SET amount_cents = 1")).rejects.toThrow("append-only");
    await expect(rows(h.db, "DELETE FROM redemption_allocations")).rejects.toThrow("append-only");
  });
});

describe("periods", () => {
  test("close, carry forward, reopen", async () => {
    const { period } = await home();
    const close = (countedCents: number, extra = {}) =>
      h.call("POST", "/periods/close", { periodId: period.id, expectedCents: 162000, countedCents, ...extra });
    expect((await close(161500)).body.error.message).toMatch(/variance/);
    expect((await h.call("POST", "/periods/close", { periodId: period.id, expectedCents: 1, countedCents: 1 })).body.error.code).toBe("drawer_changed");
    expect((await close(161500, { note: "Short five dollars" })).status).toBe(200);
    const closed = (await h.call("GET", "/home")).body;
    expect(closed).toMatchObject({ open: false, lastClosed: { expectedCents: 162000, countedCents: 161500, previousLiabilityCents: 12000, currentLiabilityCents: 24000 } });

    const jordan = await playerBy("Jordan");
    const blocked = await h.call("POST", "/wallet/debits", { playerId: jordan.id, pin: PIN, allocation: split({ replay: 100 }), idempotencyKey: key() });
    expect(blocked.body.error.code).toBe("no_open_period");

    await h.call("POST", "/periods/open", { openingFloatCents: 161500 });
    expect(await home()).toMatchObject({ period: { code: "P-025" }, drawerCents: 161500, previousLiabilityCents: 36000, currentLiabilityCents: 0, winSlipsCents: 0 });
    // Undoing an old in-store payout puts the cash back in today's drawer and shows on today's list.
    const old = (await h.call("GET", "/transactions/" + (await h.call("GET", `/players/${(await playerBy("Avery")).id}`)).body.recent[0].id)).body;
    await h.call("POST", `/transactions/${old.id}/reverse`, { reason: "Wrong player", idempotencyKey: key() });
    expect(await home()).toMatchObject({ drawerCents: 163500, redeemedCents: -7000, previousLiabilityCents: 43000 });
    expect((await h.call("GET", "/redemptions/in-store")).body).toMatchObject([{ amountCents: -2000 }]);
  });
});

describe("access", () => {
  test("signed out, wrong password, cashier limits", async () => {
    expect((await h.app.inject({ url: "/api/home" })).statusCode).toBe(401);
    expect((await h.app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "jd", password: "nope" } })).statusCode).toBe(401);
    const sam = await h.as("sam");
    const { period } = await home();
    expect((await sam("POST", "/periods/close", { periodId: period.id, expectedCents: 162000, countedCents: 162000 })).status).toBe(403);
    expect((await sam("POST", "/transactions/1/reverse", { reason: "Because", idempotencyKey: key() })).status).toBe(403);
    expect((await sam("GET", "/home")).status).toBe(200);
  });

  test("five wrong PINs lock approvals, even with the right PIN after", async () => {
    const jordan = await playerBy("Jordan");
    const attempt = (pin: string) => h.call("POST", "/wallet/debits", { playerId: jordan.id, pin, allocation: split({ replay: 100 }), idempotencyKey: key() });
    for (let i = 0; i < 4; i++) expect((await attempt("0000")).body.error.code).toBe("bad_pin");
    expect((await attempt("0000")).body.error.code).toBe("pin_locked");
    expect((await attempt(PIN)).body.error.code).toBe("pin_locked");
    await rows(h.db, "UPDATE staff SET pin_locked_until = now() - interval '1 second'");
    expect((await attempt(PIN)).status).toBe(200);
  });

  test("blocked cards, duplicate phones and duplicate slips are refused", async () => {
    const jordan = await playerBy("Jordan");
    await h.call("PATCH", `/players/${jordan.id}`, { status: "blocked" });
    expect((await h.call("POST", "/wallet/credits", { source: "win_slip", playerId: jordan.id, slipNumber: "WS-24058", idempotencyKey: key() })).body.error.code).toBe("card_blocked");
    expect((await h.call("POST", "/players", { phone: "2025550104", firstName: "A", lastName: "B" })).body.error.code).toBe("duplicate_phone");
    const [m] = (await h.call("GET", "/machines")).body;
    expect((await h.call("POST", "/win-slips", { slipNumber: "WS-24058", machineId: m.id, amountCents: 500 })).body.error.code).toBe("duplicate_slip");
  });
});
