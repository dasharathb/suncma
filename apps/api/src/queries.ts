/** Read side: turns rows into the response shapes in @suncma/shared. */
import {
  type Activity, type BookkeepingReport, type BookkeepingRow, CATEGORIES, CATEGORY_LABEL, type Category, type ClosedPeriod,
  type Dashboard, type Home, type InStoreRow, type Machine, type MachineDetail, type Me, type PeriodRef, type Player,
  type PlayerDetail, type ReportType, type ScanSummary, SOURCE_LABEL, type CreditSource, type Transaction, type TransactionDetail,
  type WinSlip, machineLabel, periodCode, receiptCode,
} from "@suncma/shared";
import type { Staff } from "./auth.ts";
import { type Queryable, one, rows } from "./db.ts";
import { notFound } from "./errors.ts";
import { drawer, findOpenPeriod, liabilities } from "./ledger.ts";

const periodRef = (p: { id: number; number: number; opened_at: Date; closed_at?: Date | null }): PeriodRef => ({
  id: p.id, code: periodCode(p.number), openedAt: p.opened_at.toISOString(), closedAt: p.closed_at?.toISOString() ?? null,
});

export async function me(db: Queryable, staff: Staff): Promise<Me> {
  const s = (await one<{ name: string; receipt_name: string; timezone: string; currency: string; is_demo: boolean }>(
    db, "SELECT * FROM stores WHERE id = $1", [staff.storeId]))!;
  const period = await findOpenPeriod(db, staff.storeId);
  return {
    staff: { id: staff.id, firstName: staff.firstName, lastName: staff.lastName, role: staff.role },
    store: { name: s.name, receiptName: s.receipt_name, timezone: s.timezone, currency: s.currency, isDemo: s.is_demo },
    period: period ? periodRef(period) : null,
  };
}

// The newest saved bookkeeping scan of a period holds its machine totals.
const LATEST_READINGS = `
  SELECT DISTINCT ON (r.machine_id) r.* FROM machine_readings r JOIN scans s ON s.id = r.scan_id
  WHERE s.status = 'saved' AND s.kind = 'bookkeeping' AND s.period_id = $2
  ORDER BY r.machine_id, s.reported_at DESC, s.id DESC`;

interface MachineRow {
  id: number; number: number; name: string; checked_in: boolean; player_id: number | null; player_name: string | null; total_in: number; total_out: number;
}

async function machineRows(db: Queryable, storeId: number, periodId: number | null, id: number | null = null): Promise<Machine[]> {
  const found = await rows<MachineRow>(db,
    `SELECT m.id, m.number, m.name, m.checked_in, p.id AS player_id, p.first_name || ' ' || p.last_name AS player_name,
            COALESCE(r.cash_in_cents + r.match_cents + r.remote_in_cents, 0) AS total_in, COALESCE(r.total_out_cents, 0) AS total_out
     FROM machines m LEFT JOIN players p ON p.id = m.checked_in_player_id
     LEFT JOIN (${LATEST_READINGS}) r ON r.machine_id = m.id
     WHERE m.store_id = $1 AND ($3::int IS NULL OR m.id = $3) ORDER BY m.number`, [storeId, periodId, id]);
  return found.map((m) => ({
    id: m.id, number: m.number, name: m.name, checkedIn: m.checked_in,
    player: m.player_id ? { id: m.player_id, name: m.player_name! } : null, totalInCents: m.total_in, totalOutCents: m.total_out,
  }));
}

export async function machineList(db: Queryable, storeId: number) {
  return machineRows(db, storeId, (await findOpenPeriod(db, storeId))?.id ?? null);
}

export async function machineDetail(db: Queryable, storeId: number, id: number): Promise<MachineDetail> {
  const period = await findOpenPeriod(db, storeId);
  const [m] = await machineRows(db, storeId, period?.id ?? null, id);
  if (!m) throw notFound("That machine");
  const slips = (await one<{ total: number; last: string | null }>(db,
    `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE period_id = $2), 0) AS total,
            (SELECT slip_number FROM win_slips WHERE machine_id = $1 AND status <> 'voided' ORDER BY scanned_at DESC, id DESC LIMIT 1) AS last
     FROM win_slips WHERE machine_id = $1 AND status <> 'voided'`, [id, period?.id ?? null]))!;
  return { ...m, winSlipsCents: slips.total, lastSlip: slips.last };
}

async function redemptions(db: Queryable, periodId: number): Promise<Record<Category, number>> {
  const found = await rows<{ category: Category; total: number }>(db,
    `SELECT a.category, SUM(a.amount_cents) AS total FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id
     WHERE t.period_id = $1 AND a.category <> 'credit_reversal' GROUP BY a.category`, [periodId]);
  return Object.fromEntries(CATEGORIES.map((c) => [c, found.find((r) => r.category === c)?.total ?? 0])) as Record<Category, number>;
}

export async function home(db: Queryable, storeId: number): Promise<Home> {
  const period = await findOpenPeriod(db, storeId);
  if (!period) return { open: false, lastClosed: await lastClosedPeriod(db, storeId) };
  const cash = await drawer(db, period);
  const owed = await liabilities(db, storeId, period.id);
  const byCategory = await redemptions(db, period.id);
  const slips = (await one<{ total: number }>(db,
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM win_slips WHERE period_id = $1 AND status <> 'voided'", [period.id]))!;
  const dashboard: Dashboard = {
    period: periodRef(period),
    drawerCents: cash.current, openingFloatCents: period.opening_float_cents, adjustmentsCents: cash.adjustments,
    previousLiabilityCents: owed.previous, currentLiabilityCents: owed.current,
    winSlipsCents: slips.total, redemptions: byCategory, redeemedCents: CATEGORIES.reduce((s, c) => s + byCategory[c], 0),
    machines: await machineRows(db, storeId, period.id),
    lastScan: (await scanList(db, storeId, { periodId: period.id, kind: "bookkeeping", limit: 1 }))[0] ?? null,
  };
  return { open: true, dashboard };
}

async function lastClosedPeriod(db: Queryable, storeId: number): Promise<ClosedPeriod | null> {
  const p = await one<{
    id: number; number: number; opened_at: Date; closed_at: Date; expected_cents: number; counted_cents: number;
    previous_liability_cents: number; current_liability_cents: number; close_note: string | null;
  }>(db, "SELECT * FROM periods WHERE store_id = $1 AND closed_at IS NOT NULL ORDER BY number DESC LIMIT 1", [storeId]);
  return p ? {
    ...periodRef(p), expectedCents: p.expected_cents, countedCents: p.counted_cents,
    previousLiabilityCents: p.previous_liability_cents, currentLiabilityCents: p.current_liability_cents, note: p.close_note,
  } : null;
}

export async function inStoreRedemptions(db: Queryable, storeId: number): Promise<InStoreRow[]> {
  const period = await findOpenPeriod(db, storeId);
  if (!period) return [];
  // A debit reversed within this period cancels out, so neither row is listed.
  // Reversing a debit from an earlier period does change this period's total, so that row stays.
  const found = await rows<{
    tx_id: number; receipt_no: number; created_at: Date; number: number | null; name: string | null; slip_number: string | null; player: string; amount: number;
  }>(db,
    `SELECT t.id AS tx_id, t.receipt_no, t.created_at, m.number, m.name, ws.slip_number,
            p.first_name || ' ' || p.last_name AS player, SUM(a.amount_cents) AS amount
     FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id JOIN players p ON p.id = t.player_id
     JOIN wallet_transactions c ON c.id = a.credit_tx_id
     LEFT JOIN win_slips ws ON ws.id = c.slip_id LEFT JOIN machines m ON m.id = ws.machine_id
     WHERE t.period_id = $1 AND a.category = 'in_store'
       AND NOT EXISTS (SELECT 1 FROM wallet_transactions x WHERE x.period_id = $1 AND (x.reverses_id = t.id OR x.id = t.reverses_id))
     GROUP BY t.id, m.id, ws.id, p.id ORDER BY t.id DESC`, [period.id]);
  return found.map((r) => ({
    txId: r.tx_id, time: r.created_at.toISOString(), machine: r.number === null ? null : machineLabel({ number: r.number, name: r.name! }),
    slip: r.slip_number, player: r.player, amountCents: r.amount, receipt: receiptCode(r.receipt_no),
  }));
}

// ---- Players ----

interface PlayerRow {
  id: number; card_number: string; first_name: string; last_name: string; phone: string; email: string | null; photo: string | null;
  status: "active" | "blocked"; balance_cents: number; created_at: Date;
}
const player = (p: PlayerRow): Player => ({
  id: p.id, cardNumber: p.card_number, firstName: p.first_name, lastName: p.last_name, phone: p.phone, email: p.email,
  photo: p.photo, status: p.status, balanceCents: p.balance_cents, createdAt: p.created_at.toISOString(),
});
const PLAYER = "id, card_number, first_name, last_name, phone, email, photo, status, balance_cents, created_at";
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

export async function playerList(db: Queryable, storeId: number, q: string, status: string | null): Promise<Player[]> {
  const digits = q.replace(/\D/g, "");
  return (await rows<PlayerRow>(db,
    `SELECT ${PLAYER} FROM players WHERE store_id = $1 AND ($2::text IS NULL OR status = $2)
       AND (first_name || ' ' || last_name ILIKE $3 OR card_number ILIKE $3 OR ($4 <> '' AND phone LIKE '%' || $4 || '%'))
     ORDER BY card_number LIMIT 200`,
    // Only treat the text as a phone number when it has no letters, so "SC-10" doesn't match phones.
    [storeId, status, like(q), /[a-z]/i.test(q) ? "" : digits])).map(player);
}

export async function playerDetail(db: Queryable, storeId: number, id: number): Promise<PlayerDetail> {
  const p = await one<PlayerRow>(db, `SELECT ${PLAYER} FROM players WHERE id = $1 AND store_id = $2`, [id, storeId]);
  if (!p) throw notFound("That player");
  return { ...player(p), recent: await transactions(db, storeId, "t.player_id = $2", [id], 20) };
}

// ---- Transactions ----

interface TxRow {
  id: number; receipt_no: number; period_number: number; created_at: Date; kind: Transaction["kind"]; source: CreditSource | null;
  player_id: number; player_name: string; card_number: string; amount_cents: number; balance_after_cents: number; note: string | null;
  slip_number: string | null; staff_name: string; reversed: boolean; reverses_receipt: number | null; categories: Category[] | null;
}

function typeLabel(t: TxRow): string {
  if (t.kind === "reversal") return `Reversal of ${receiptCode(t.reverses_receipt!)}`;
  if (t.kind === "credit") return `${SOURCE_LABEL[t.source!]} credit`;
  return t.categories?.length === 1 ? `${CATEGORY_LABEL[t.categories[0]!]} debit` : "Split debit";
}

const transaction = (t: TxRow): Transaction => ({
  id: t.id, receipt: receiptCode(t.receipt_no), period: periodCode(t.period_number), time: t.created_at.toISOString(), kind: t.kind,
  type: typeLabel(t), player: { id: t.player_id, name: t.player_name, cardNumber: t.card_number },
  amountCents: t.amount_cents, balanceAfterCents: t.balance_after_cents, status: t.reversed ? "reversed" : "completed",
  note: t.note, slip: t.slip_number, staff: t.staff_name,
});

async function transactionRows(db: Queryable, storeId: number, where: string, params: unknown[], limit: number): Promise<TxRow[]> {
  return rows<TxRow>(db,
    `SELECT t.id, t.receipt_no, pe.number AS period_number, t.created_at, t.kind, t.source, t.amount_cents, t.balance_after_cents, t.note,
            p.id AS player_id, p.first_name || ' ' || p.last_name AS player_name, p.card_number, ws.slip_number,
            st.first_name || ' ' || st.last_name AS staff_name, o.receipt_no AS reverses_receipt,
            EXISTS (SELECT 1 FROM wallet_transactions r WHERE r.reverses_id = t.id) AS reversed,
            (SELECT array_agg(DISTINCT a.category) FROM redemption_allocations a WHERE a.tx_id = t.id) AS categories
     FROM wallet_transactions t JOIN players p ON p.id = t.player_id JOIN periods pe ON pe.id = t.period_id
     JOIN staff st ON st.id = t.created_by LEFT JOIN win_slips ws ON ws.id = t.slip_id
     LEFT JOIN wallet_transactions o ON o.id = t.reverses_id
     WHERE t.store_id = $1 AND ${where} ORDER BY t.id DESC LIMIT ${limit}`, [storeId, ...params]);
}
const transactions = async (...args: Parameters<typeof transactionRows>) => (await transactionRows(...args)).map(transaction);

export async function transactionDetail(db: Queryable, storeId: number, id: number): Promise<TransactionDetail> {
  const [t] = await transactionRows(db, storeId, "t.id = $2", [id], 1);
  if (!t) throw notFound("That transaction");
  const split = await rows<{ category: Category; total: number }>(db,
    `SELECT category, SUM(amount_cents) AS total FROM redemption_allocations
     WHERE tx_id = $1 AND category <> 'credit_reversal' GROUP BY category`, [id]);
  const balance = (await one<{ balance_cents: number }>(db, "SELECT balance_cents FROM players WHERE id = $1", [t.player_id]))!;
  return {
    ...transaction(t),
    allocation: Object.fromEntries(split.map((s) => [s.category, Math.abs(s.total)])),
    currentBalanceCents: balance.balance_cents, reversible: t.kind !== "reversal" && !t.reversed,
    reversesReceipt: t.reverses_receipt ? receiptCode(t.reverses_receipt) : null,
  };
}

// ---- Win slips ----

async function slips(db: Queryable, storeId: number, where: string, params: unknown[], limit = 200): Promise<WinSlip[]> {
  const found = await rows<{
    id: number; slip_number: string; scanned_at: Date; number: number; name: string; player_id: number | null; player_name: string | null;
    amount_cents: number; remaining: number | null; status: WinSlip["status"]; void_reason: string | null;
  }>(db,
    `SELECT w.id, w.slip_number, w.scanned_at, m.number, m.name, w.player_id, p.first_name || ' ' || p.last_name AS player_name,
            w.amount_cents, w.status, w.void_reason,
            (SELECT l.remaining_cents FROM credit_lots l WHERE l.slip_id = w.id ORDER BY l.credit_tx_id DESC LIMIT 1) AS remaining
     FROM win_slips w JOIN machines m ON m.id = w.machine_id LEFT JOIN players p ON p.id = w.player_id
     WHERE w.store_id = $1 AND ${where} ORDER BY w.scanned_at DESC, w.id DESC LIMIT ${limit}`, [storeId, ...params]);
  return found.map((s) => ({
    id: s.id, slipNumber: s.slip_number, scannedAt: s.scanned_at.toISOString(), machine: machineLabel(s), machineNumber: s.number,
    player: s.player_id ? { id: s.player_id, name: s.player_name! } : null, amountCents: s.amount_cents,
    redeemedCents: s.status === "credited" ? s.amount_cents - s.remaining! : 0, status: s.status, voidReason: s.void_reason,
  }));
}

export const slipList = (db: Queryable, storeId: number, q: string, status: string | null) =>
  slips(db, storeId, `($2::text IS NULL OR w.status = $2)
    AND (w.slip_number ILIKE $3 OR COALESCE(p.first_name || ' ' || p.last_name, '') ILIKE $3)`, [status, like(q)]);

export async function slipDetail(db: Queryable, storeId: number, id: number): Promise<WinSlip> {
  const [s] = await slips(db, storeId, "w.id = $2", [id], 1);
  if (!s) throw notFound("That slip");
  return s;
}

/** The open (or last) period, or one calendar day in the store's time zone. */
export async function activity(db: Queryable, storeId: number, date: string | null): Promise<Activity> {
  if (date) {
    const day = (column: string) =>
      `(${column} AT TIME ZONE (SELECT timezone FROM stores WHERE id = $1))::date = $2::date`;
    return {
      period: null, transactions: await transactions(db, storeId, day("t.created_at"), [date], 500),
      slips: await slips(db, storeId, `${day("w.scanned_at")} AND w.status = 'credited'`, [date], 500),
    };
  }
  const p = await one<{ id: number; number: number; opened_at: Date; closed_at: Date | null }>(
    db, "SELECT * FROM periods WHERE store_id = $1 ORDER BY number DESC LIMIT 1", [storeId]);
  if (!p) return { period: null, transactions: [], slips: [] };
  return {
    period: periodRef(p), transactions: await transactions(db, storeId, "t.period_id = $2", [p.id], 500),
    slips: await slips(db, storeId, "w.period_id = $2 AND w.status = 'credited'", [p.id], 500),
  };
}

// ---- Reports ----

export async function scanList(db: Queryable, storeId: number, f: { periodId?: number; kind?: ReportType; limit: number }): Promise<ScanSummary[]> {
  const found = await rows<{ id: number; reference: string; kind: ReportType; reported_at: Date; machines: number; total_in: number; total_out: number }>(db,
    `SELECT s.id, s.reference, s.kind, s.reported_at, COUNT(r.machine_id) AS machines,
            COALESCE(SUM(r.cash_in_cents + r.match_cents + r.remote_in_cents), 0) AS total_in, COALESCE(SUM(r.total_out_cents), 0) AS total_out
     FROM scans s LEFT JOIN machine_readings r ON r.scan_id = s.id
     WHERE s.store_id = $1 AND s.status = 'saved' AND ($2::int IS NULL OR s.period_id = $2) AND ($3::text IS NULL OR s.kind = $3)
     GROUP BY s.id ORDER BY s.reported_at DESC, s.id DESC LIMIT $4`, [storeId, f.periodId ?? null, f.kind ?? null, f.limit]);
  return found.map((s) => ({
    id: s.id, reference: s.reference, kind: s.kind, reportedAt: s.reported_at.toISOString(), machines: s.machines,
    totalInCents: s.total_in, totalOutCents: s.total_out,
  }));
}

const NUMBERS = ["cashIn", "match", "remoteIn", "totalIn", "totalOut", "remoteOut", "lottery", "giftCard", "inStore", "replay", "notRedeemed"] as const;

export async function bookkeeping(db: Queryable, storeId: number, type: ReportType, from: Date, to: Date): Promise<BookkeepingReport> {
  const found = await rows<{ machineId: number; remoteFromId: number | null; number: number; name: string } & Record<(typeof NUMBERS)[number], number>>(db,
    `WITH latest AS (
       SELECT DISTINCT ON (s.period_id, r.machine_id) r.*, s.period_id, s.reported_at
       FROM machine_readings r JOIN scans s ON s.id = r.scan_id
       WHERE s.store_id = $1 AND s.status = 'saved' AND s.kind = $2 AND s.reported_at BETWEEN $3 AND $4
       ORDER BY s.period_id, r.machine_id, s.reported_at DESC, s.id DESC
     ), readings AS (
       SELECT machine_id, SUM(cash_in_cents) AS cash_in, SUM(match_cents) AS match, SUM(remote_in_cents) AS remote_in,
              SUM(total_out_cents) AS total_out, SUM(remote_out_cents) AS remote_out FROM latest GROUP BY machine_id
     ), edits AS (
       SELECT * FROM report_edits WHERE store_id = $1 AND kind = $2 AND at BETWEEN $3 AND $4
     ), edited AS (
       SELECT e.machine_id,
              -- Receipts show running totals, so a later one that prints remote in already includes what was typed before it.
              SUM(e.amount_cents) FILTER (WHERE e.field = 'remote_in' AND NOT EXISTS (SELECT 1 FROM latest l
                WHERE l.machine_id = e.machine_id AND l.period_id = e.period_id AND l.reported_at > e.at AND l.remote_in_cents > 0)) AS remote_in,
              SUM(e.amount_cents) FILTER (WHERE e.field = 'lottery') AS lottery,
              SUM(e.amount_cents) FILTER (WHERE e.field = 'gift_card') AS gift_card,
              SUM(e.amount_cents) FILTER (WHERE e.field = 'replay') AS replay
       FROM edits e GROUP BY e.machine_id
     ), links AS (
       SELECT machine_id, period_id, for_machine_id, SUM(amount_cents)::integer AS amount FROM edits
       WHERE field = 'linked_replay' GROUP BY machine_id, period_id, for_machine_id HAVING SUM(amount_cents) <> 0
     ), sources AS (
       SELECT for_machine_id, MIN(machine_id) AS machine_id FROM links GROUP BY for_machine_id HAVING COUNT(DISTINCT machine_id) = 1
     ), replayed AS (
       -- A replay taken from the wallet and its remote in are the same money, so linked remote ins replace the ledger's figure.
       SELECT machine_id, SUM(amount) AS amount FROM (
         SELECT l.machine_id, a.amount_cents AS amount
         FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id JOIN credit_lots l ON l.credit_tx_id = a.credit_tx_id
         WHERE t.store_id = $1 AND t.created_at BETWEEN $3 AND $4 AND a.category = 'replay'
           AND NOT EXISTS (SELECT 1 FROM links k WHERE k.machine_id = l.machine_id AND k.period_id = t.period_id)
         UNION ALL SELECT machine_id, amount FROM links) x GROUP BY machine_id
     ), redeemed AS (
       SELECT l.machine_id,
              SUM(a.amount_cents) FILTER (WHERE a.category = 'lottery') AS lottery,
              SUM(a.amount_cents) FILTER (WHERE a.category = 'gift_card') AS gift_card,
              SUM(a.amount_cents) FILTER (WHERE a.category = 'in_store') AS in_store
       FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id JOIN credit_lots l ON l.credit_tx_id = a.credit_tx_id
       WHERE t.store_id = $1 AND t.created_at BETWEEN $3 AND $4 GROUP BY l.machine_id
     ), owed AS (
       SELECT o.machine_id, SUM(o.amount_cents) AS amount FROM outstanding o JOIN win_slips w ON w.id = o.slip_id
       WHERE o.store_id = $1 AND w.scanned_at BETWEEN $3 AND $4 GROUP BY o.machine_id
     )
     SELECT m.id AS "machineId", s.machine_id AS "remoteFromId", m.number, m.name,
            COALESCE(r.cash_in, 0) AS "cashIn", COALESCE(r.match, 0) AS match, COALESCE(r.remote_in, 0) + COALESCE(e.remote_in, 0) AS "remoteIn",
            COALESCE(r.cash_in + r.match + r.remote_in, 0) + COALESCE(e.remote_in, 0) AS "totalIn", COALESCE(r.total_out, 0) AS "totalOut",
            COALESCE(r.remote_out, 0) AS "remoteOut", COALESCE(d.lottery, 0) + COALESCE(e.lottery, 0) AS lottery,
            COALESCE(d.gift_card, 0) + COALESCE(e.gift_card, 0) AS "giftCard", COALESCE(d.in_store, 0) AS "inStore",
            COALESCE(p.amount, 0) + COALESCE(e.replay, 0) AS replay, COALESCE(o.amount, 0) AS "notRedeemed"
     FROM machines m LEFT JOIN readings r ON r.machine_id = m.id LEFT JOIN redeemed d ON d.machine_id = m.id
     LEFT JOIN edited e ON e.machine_id = m.id LEFT JOIN replayed p ON p.machine_id = m.id LEFT JOIN sources s ON s.for_machine_id = m.id
     LEFT JOIN owed o ON o.machine_id = m.id WHERE m.store_id = $1 ORDER BY m.number`, [storeId, type, from, to]);
  // Redemptions paid from promotions and corrections belong to no machine; without this row totals wouldn't match the dashboard.
  const other = await one<{ lottery: number; giftCard: number; inStore: number; replay: number }>(db,
    `SELECT COALESCE(SUM(a.amount_cents) FILTER (WHERE a.category = 'lottery'), 0) AS lottery,
            COALESCE(SUM(a.amount_cents) FILTER (WHERE a.category = 'gift_card'), 0) AS "giftCard",
            COALESCE(SUM(a.amount_cents) FILTER (WHERE a.category = 'in_store'), 0) AS "inStore",
            COALESCE(SUM(a.amount_cents) FILTER (WHERE a.category = 'replay'), 0) AS replay
     FROM redemption_allocations a JOIN wallet_transactions t ON t.id = a.tx_id JOIN wallet_transactions c ON c.id = a.credit_tx_id
     WHERE t.store_id = $1 AND t.created_at BETWEEN $3 AND $4 AND c.slip_id IS NULL AND $2::text IS NOT NULL`, [storeId, type, from, to]);
  const blank = { ...Object.fromEntries(NUMBERS.map((k) => [k, 0])), machineId: null, remoteFromId: null } as unknown as Omit<BookkeepingRow, "machine">;
  const list: BookkeepingRow[] = found.map(({ number, name, ...r }) => ({ machine: machineLabel({ number, name }), ...r }));
  if (other && Object.values(other).some((v) => v !== 0)) list.push({ ...blank, ...other, machine: "No machine" });
  const total: BookkeepingRow = { ...blank, machine: "Total" };
  for (const r of list) for (const k of NUMBERS) total[k] += r[k];
  const period = await one<{ number: number }>(db,
    "SELECT number FROM periods WHERE store_id = $1 AND opened_at <= $3 AND COALESCE(closed_at, 'infinity') >= $2 ORDER BY number DESC LIMIT 1",
    [storeId, from, to]);
  return { type, from: from.toISOString(), to: to.toISOString(), period: period ? periodCode(period.number) : null, rows: list, total };
}
