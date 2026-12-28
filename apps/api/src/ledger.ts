/**
 * Every write that touches money. Each one locks the store row first, so postings at one
 * store happen strictly one after another and totals can't be read half-updated.
 */
import { CATEGORIES, type Category, type SaveScanBody, formatMoney, receiptCode, periodCode } from "@suncma/shared";
import type { z } from "zod";
import type { Staff } from "./auth.ts";
import { type Db, type Queryable, type Tx, one, rows, transaction } from "./db.ts";
import { badRequest, conflict, notFound } from "./errors.ts";

export interface Ctx { db: Db; staff: Staff; now: Date }

interface PeriodRow { id: number; number: number; opened_at: Date; opening_float_cents: number }
interface TxRow {
  id: number; player_id: number; period_id: number; kind: string; amount_cents: number; slip_id: number | null; receipt_no: number;
}

export function locked<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(ctx.db, async (tx) => {
    await tx.query("SELECT 1 FROM stores WHERE id = $1 FOR UPDATE", [ctx.staff.storeId]);
    return fn(tx);
  });
}

export const findOpenPeriod = (db: Queryable, storeId: number) =>
  one<PeriodRow>(db, "SELECT * FROM periods WHERE store_id = $1 AND closed_at IS NULL", [storeId]);

async function openPeriodOrFail(tx: Tx, storeId: number): Promise<PeriodRow> {
  const p = await findOpenPeriod(tx, storeId);
  if (!p) throw conflict("No period is open. Open the next period first.", "no_open_period");
  return p;
}

async function nextNumber(tx: Tx, storeId: number, column: "next_receipt" | "next_card"): Promise<number> {
  return (await one<{ n: number }>(tx,
    `UPDATE stores SET ${column} = ${column} + 1 WHERE id = $1 RETURNING ${column} - 1 AS n`, [storeId]))!.n;
}

/** A retry of a request that already went through returns the first result instead of posting twice. */
async function alreadyPosted(tx: Tx, storeId: number, key: string): Promise<number | undefined> {
  return (await one<{ id: number }>(tx,
    "SELECT id FROM wallet_transactions WHERE store_id = $1 AND idempotency_key = $2", [storeId, key]))?.id;
}

async function activePlayer(tx: Tx, storeId: number, playerId: number) {
  const p = await one<{ id: number; balance_cents: number; status: string }>(tx,
    "SELECT id, balance_cents, status FROM players WHERE id = $1 AND store_id = $2", [playerId, storeId]);
  if (!p) throw notFound("That player");
  if (p.status !== "active") throw conflict("This player's card is blocked", "card_blocked");
  return p;
}

async function post(tx: Tx, ctx: Ctx, t: {
  periodId: number; playerId: number; kind: "credit" | "debit" | "reversal"; amountCents: number; key: string;
  source?: string; slipId?: number | null; reversesId?: number; note?: string | null; pinApproved?: boolean;
}): Promise<number> {
  const player = await one<{ balance_cents: number }>(tx,
    "UPDATE players SET balance_cents = balance_cents + $2 WHERE id = $1 RETURNING balance_cents", [t.playerId, t.amountCents]);
  const receipt = await nextNumber(tx, ctx.staff.storeId, "next_receipt");
  return (await one<{ id: number }>(tx,
    `INSERT INTO wallet_transactions (store_id, period_id, receipt_no, player_id, kind, source, amount_cents, balance_after_cents,
       slip_id, reverses_id, note, created_by, pin_approved, idempotency_key, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [ctx.staff.storeId, t.periodId, receipt, t.playerId, t.kind, t.source ?? null, t.amountCents, player!.balance_cents,
      t.slipId ?? null, t.reversesId ?? null, t.note || null, ctx.staff.id, t.pinApproved ?? false, t.key, ctx.now]))!.id;
}

const allocate = (tx: Tx, txId: number, creditTxId: number, category: string, amount: number) =>
  tx.query("INSERT INTO redemption_allocations (tx_id, credit_tx_id, category, amount_cents) VALUES ($1,$2,$3,$4)",
    [txId, creditTxId, category, amount]);

export async function drawer(db: Queryable, period: Pick<PeriodRow, "id" | "opening_float_cents">) {
  const r = (await one<{ adjustments: number; paid: number }>(db,
    `SELECT (SELECT COALESCE(SUM(amount_cents), 0) FROM drawer_adjustments WHERE period_id = $1) AS adjustments,
            (SELECT COALESCE(SUM(a.amount_cents), 0) FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id
             WHERE t.period_id = $1 AND a.category = 'in_store') AS paid`, [period.id]))!;
  return { adjustments: r.adjustments, current: period.opening_float_cents + r.adjustments - r.paid };
}

/** Money owed, split into what was won before this period and what was won during it. */
export async function liabilities(db: Queryable, storeId: number, periodId: number) {
  return (await one<{ previous: number; current: number }>(db,
    `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE period_id <> $2), 0) AS previous,
            COALESCE(SUM(amount_cents) FILTER (WHERE period_id = $2), 0) AS current
     FROM outstanding WHERE store_id = $1`, [storeId, periodId]))!;
}

// ---- Wallet ----

export function creditFromSlip(ctx: Ctx, b: { playerId: number; slipNumber: string; note?: string; idempotencyKey: string }): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const done = await alreadyPosted(tx, storeId, b.idempotencyKey);
    if (done) return done;
    const period = await openPeriodOrFail(tx, storeId);
    await activePlayer(tx, storeId, b.playerId);
    const slip = await one<{ id: number; amount_cents: number; status: string }>(tx,
      "SELECT id, amount_cents, status FROM win_slips WHERE store_id = $1 AND slip_number = $2 AND status <> 'voided'", [storeId, b.slipNumber]);
    if (!slip) throw notFound(`Slip ${b.slipNumber}`);
    if (slip.status === "credited") throw conflict(`Slip ${b.slipNumber} has already been credited`, "slip_used");
    await tx.query("UPDATE win_slips SET status = 'credited', player_id = $2 WHERE id = $1", [slip.id, b.playerId]);
    return post(tx, ctx, {
      periodId: period.id, playerId: b.playerId, kind: "credit", source: "win_slip", amountCents: slip.amount_cents,
      slipId: slip.id, note: b.note, key: b.idempotencyKey,
    });
  });
}

/** Credit without a slip. The caller must have checked the PIN. */
export function creditManual(ctx: Ctx, b: {
  playerId: number; source: "promotion" | "correction"; amountCents: number; note: string; idempotencyKey: string;
}): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const done = await alreadyPosted(tx, storeId, b.idempotencyKey);
    if (done) return done;
    const period = await openPeriodOrFail(tx, storeId);
    await activePlayer(tx, storeId, b.playerId);
    return post(tx, ctx, {
      periodId: period.id, playerId: b.playerId, kind: "credit", source: b.source, amountCents: b.amountCents,
      note: b.note, key: b.idempotencyKey, pinApproved: true,
    });
  });
}

/** The caller must have checked the PIN. */
export function debit(ctx: Ctx, b: {
  playerId: number; allocation: Record<Category, number>; note?: string; idempotencyKey: string;
}): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const done = await alreadyPosted(tx, storeId, b.idempotencyKey);
    if (done) return done;
    const total = CATEGORIES.reduce((sum, c) => sum + b.allocation[c], 0);
    if (total <= 0) throw badRequest("Enter an amount in at least one category");
    const period = await openPeriodOrFail(tx, storeId);
    const player = await activePlayer(tx, storeId, b.playerId);
    if (total > player.balance_cents)
      throw conflict(`The wallet only holds ${formatMoney(player.balance_cents)}`, "insufficient_balance");
    const cash = await drawer(tx, period);
    if (b.allocation.in_store > cash.current)
      throw conflict(`The drawer only holds ${formatMoney(cash.current)}`, "insufficient_drawer");

    const txId = await post(tx, ctx, {
      periodId: period.id, playerId: b.playerId, kind: "debit", amountCents: -total, note: b.note, key: b.idempotencyKey, pinApproved: true,
    });
    // Draw on the newest win first: the slip just handed over is the one being cashed.
    const lots = await rows<{ credit_tx_id: number; remaining_cents: number }>(tx,
      "SELECT credit_tx_id, remaining_cents FROM credit_lots WHERE player_id = $1 AND remaining_cents > 0 ORDER BY credit_tx_id DESC", [b.playerId]);
    for (const category of CATEGORIES) {
      let left = b.allocation[category];
      while (left > 0) {
        const lot = lots[0];
        if (!lot) throw new Error(`Ledger mismatch: player ${b.playerId} balance exceeds remaining credits`);
        const take = Math.min(left, lot.remaining_cents);
        await allocate(tx, txId, lot.credit_tx_id, category, take);
        left -= take;
        lot.remaining_cents -= take;
        if (lot.remaining_cents === 0) lots.shift();
      }
    }
    return txId;
  });
}

export function reverse(ctx: Ctx, originalId: number, b: { reason: string; idempotencyKey: string }): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const done = await alreadyPosted(tx, storeId, b.idempotencyKey);
    if (done) return done;
    const period = await openPeriodOrFail(tx, storeId);
    const t = await one<TxRow & { reversed: boolean }>(tx,
      `SELECT t.*, EXISTS (SELECT 1 FROM wallet_transactions r WHERE r.reverses_id = t.id) AS reversed
       FROM wallet_transactions t WHERE t.id = $1 AND t.store_id = $2`, [originalId, storeId]);
    if (!t) throw notFound("That transaction");
    if (t.kind === "reversal") throw conflict("A reversal can't be reversed. Post a new transaction instead.");
    if (t.reversed) throw conflict(`${receiptCode(t.receipt_no)} has already been reversed`, "already_reversed");

    if (t.kind === "credit") {
      const lot = await one<{ remaining_cents: number }>(tx, "SELECT remaining_cents FROM credit_lots WHERE credit_tx_id = $1", [t.id]);
      if (lot!.remaining_cents !== t.amount_cents)
        throw conflict("Part of this credit has been spent. Reverse the debit first.", "credit_spent");
    }
    const id = await post(tx, ctx, {
      periodId: period.id, playerId: t.player_id, kind: "reversal", amountCents: -t.amount_cents,
      slipId: t.slip_id, reversesId: t.id, note: b.reason, key: b.idempotencyKey,
    });
    if (t.kind === "credit") {
      await allocate(tx, id, t.id, "credit_reversal", t.amount_cents);
      if (t.slip_id) await tx.query("UPDATE win_slips SET status = 'unassigned', player_id = NULL WHERE id = $1", [t.slip_id]);
    } else {
      await tx.query(
        `INSERT INTO redemption_allocations (tx_id, credit_tx_id, category, amount_cents)
         SELECT $1, credit_tx_id, category, -amount_cents FROM redemption_allocations WHERE tx_id = $2 ORDER BY id`, [id, t.id]);
    }
    return id;
  });
}

// ---- Drawer and periods ----

export function adjustDrawer(ctx: Ctx, b: { type: "add" | "remove"; amountCents: number; reason: string; idempotencyKey: string }): Promise<void> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    if (await one(tx, "SELECT 1 FROM drawer_adjustments WHERE store_id = $1 AND idempotency_key = $2", [storeId, b.idempotencyKey])) return;
    const period = await openPeriodOrFail(tx, storeId);
    const cash = await drawer(tx, period);
    if (b.type === "remove" && b.amountCents > cash.current)
      throw conflict(`The drawer only holds ${formatMoney(cash.current)}`, "insufficient_drawer");
    const receipt = await nextNumber(tx, storeId, "next_receipt");
    await tx.query(
      `INSERT INTO drawer_adjustments (store_id, period_id, receipt_no, amount_cents, reason, created_by, idempotency_key, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [storeId, period.id, receipt, b.type === "add" ? b.amountCents : -b.amountCents, b.reason, ctx.staff.id, b.idempotencyKey, ctx.now]);
  });
}

export function closePeriod(ctx: Ctx, b: { periodId: number; expectedCents: number; countedCents: number; note?: string }): Promise<void> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const period = await openPeriodOrFail(tx, storeId);
    if (period.id !== b.periodId) throw conflict("That period is already closed", "period_changed");
    const { current: expected } = await drawer(tx, period);
    if (expected !== b.expectedCents)
      throw conflict(`The drawer changed while you were counting. It should now hold ${formatMoney(expected)}.`, "drawer_changed");
    if (b.countedCents !== expected && !b.note) throw badRequest("Add a note that explains the variance");
    const owed = await liabilities(tx, storeId, period.id);
    await tx.query(
      `UPDATE periods SET closed_at = $2, closed_by = $3, expected_cents = $4, counted_cents = $5,
         previous_liability_cents = $6, current_liability_cents = $7, close_note = $8 WHERE id = $1`,
      [period.id, ctx.now, ctx.staff.id, expected, b.countedCents, owed.previous, owed.current, b.note || null]);
  });
}

export function openPeriod(ctx: Ctx, openingFloatCents: number): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const current = await findOpenPeriod(tx, storeId);
    if (current) throw conflict(`Period ${periodCode(current.number)} is already open`, "period_open");
    return (await one<{ id: number }>(tx,
      `INSERT INTO periods (store_id, number, opened_at, opened_by, opening_float_cents)
       SELECT $1, COALESCE(MAX(number), 0) + 1, $2, $3, $4 FROM periods WHERE store_id = $1 RETURNING id`,
      [storeId, ctx.now, ctx.staff.id, openingFloatCents]))!.id;
  });
}

// ---- Win slips ----

export function addSlip(ctx: Ctx, b: { slipNumber: string; machineId: number; amountCents: number }): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const period = await openPeriodOrFail(tx, storeId);
    if (!(await one(tx, "SELECT 1 FROM machines WHERE id = $1 AND store_id = $2", [b.machineId, storeId]))) throw notFound("That machine");
    if (await one(tx, "SELECT 1 FROM win_slips WHERE store_id = $1 AND slip_number = $2 AND status <> 'voided'", [storeId, b.slipNumber]))
      throw conflict(`Slip ${b.slipNumber} has already been scanned`, "duplicate_slip");
    return (await one<{ id: number }>(tx,
      `INSERT INTO win_slips (store_id, period_id, machine_id, slip_number, amount_cents, scanned_at, scanned_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [storeId, period.id, b.machineId, b.slipNumber, b.amountCents, ctx.now, ctx.staff.id]))!.id;
  });
}

export function voidSlip(ctx: Ctx, slipId: number, reason: string): Promise<void> {
  return locked(ctx, async (tx) => {
    const slip = await one<{ status: string }>(tx, "SELECT status FROM win_slips WHERE id = $1 AND store_id = $2", [slipId, ctx.staff.storeId]);
    if (!slip) throw notFound("That slip");
    if (slip.status !== "unassigned") throw conflict("Only an unassigned slip can be voided");
    await tx.query("UPDATE win_slips SET status = 'voided', void_reason = $2 WHERE id = $1", [slipId, reason]);
  });
}

// ---- Players ----

export function createPlayer(ctx: Ctx, b: {
  phone: string; firstName: string; lastName: string; email?: string | null; passwordHash?: string | null; photo?: string | null;
}): Promise<number> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const dup = await one<{ card_number: string }>(tx, "SELECT card_number FROM players WHERE store_id = $1 AND phone = $2", [storeId, b.phone]);
    if (dup) throw conflict(`That phone number already belongs to card ${dup.card_number}`, "duplicate_phone");
    const card = await nextNumber(tx, storeId, "next_card");
    return (await one<{ id: number }>(tx,
      `INSERT INTO players (store_id, card_number, first_name, last_name, phone, email, password_hash, photo, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [storeId, `SC-${card}`, b.firstName, b.lastName, b.phone, b.email ?? null, b.passwordHash ?? null, b.photo ?? null, ctx.now]))!.id;
  });
}

// ---- Scanned reports ----

/**
 * Turns a reviewed draft into the figures reports use. Master unit receipts show running totals,
 * so the latest saved scan of a period replaces earlier ones instead of adding to them.
 */
export function saveScan(ctx: Ctx, scanId: number, b: z.output<typeof SaveScanBody>): Promise<void> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const period = await openPeriodOrFail(tx, storeId);
    const scan = await one<{ status: string }>(tx, "SELECT status FROM scans WHERE id = $1 AND store_id = $2", [scanId, storeId]);
    if (!scan) throw notFound("That scan");
    if (scan.status === "saved") throw conflict("This receipt has already been saved", "scan_saved");
    const reportedAt = new Date(b.reportedAt);
    if (reportedAt < period.opened_at || reportedAt.getTime() > ctx.now.getTime() + 60_000)
      throw badRequest("The report time must fall inside the open period");
    const count = (await one<{ n: number }>(tx, "SELECT COUNT(*) AS n FROM scans WHERE period_id = $1 AND status = 'saved'", [period.id]))!.n;
    const reference = `PR-${String(period.number).padStart(3, "0")}-${String(count + 1).padStart(2, "0")}`;
    await tx.query("UPDATE scans SET status = 'saved', kind = $2, reported_at = $3, period_id = $4, reference = $5 WHERE id = $1",
      [scanId, b.kind, reportedAt, period.id, reference]);
    for (const r of b.readings) {
      const machine = await one<{ id: number }>(tx,
        `INSERT INTO machines (store_id, number, name) VALUES ($1, $2, $3)
         ON CONFLICT (store_id, number) DO UPDATE SET number = EXCLUDED.number RETURNING id`, [storeId, r.number, `Machine ${r.number}`]);
      await tx.query("INSERT INTO machine_readings VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [scanId, machine!.id, r.cashInCents, r.matchCents, r.remoteInCents, r.totalOutCents, r.remoteOutCents]);
    }
  });
}

