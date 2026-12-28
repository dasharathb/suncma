import { z } from "zod";

export const CATEGORIES = ["in_store", "lottery", "gift_card", "replay"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  in_store: "In-store", lottery: "Lottery", gift_card: "Gift card", replay: "Replay",
};

export const CREDIT_SOURCES = ["win_slip", "promotion", "correction"] as const;
export type CreditSource = (typeof CREDIT_SOURCES)[number];
export const SOURCE_LABEL: Record<CreditSource, string> = {
  win_slip: "Win slip", promotion: "Promotion", correction: "Correction",
};

// ---- Money: integer cents everywhere, formatted only at the edge ----

export function formatMoney(cents: number, opts: { sign?: boolean; currency?: string } = {}): string {
  const text = (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: opts.currency ?? "USD" });
  if (cents < 0) return `−${text}`;
  return opts.sign && cents > 0 ? `+${text}` : text;
}

/** Parses "$1,234.5" to 123450. Returns null for anything that is not a plain amount. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, "");
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return cents <= MAX_CENTS ? cents : null;
}

export const MAX_CENTS = 100_000_000; // $1,000,000, far below the integer column limit

export const receiptCode = (n: number) => `R-${String(n).padStart(4, "0")}`;
export const periodCode = (n: number) => `P-${String(n).padStart(3, "0")}`;
export const machineLabel = (m: { number: number; name: string }) => `${String(m.number).padStart(2, "0")} · ${m.name}`;
export const formatPhone = (d: string) =>
  d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : `+${d}`;

/** Turns a wall clock time in a time zone ("2026-11-24", "09:00") into an instant. */
export function zonedToInstant(date: string, time: string, timeZone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  const offsetAt = (t: number) => Date.parse(new Date(t).toLocaleString("sv-SE", { timeZone }).replace(" ", "T") + "Z") - t;
  // The second look settles times close to a clock change.
  return new Date(wanted - offsetAt(wanted - offsetAt(wanted)));
}

/** The reverse: an instant as the store's wall clock shows it, "2026-11-24T09:00". */
export const instantToZoned = (at: Date | string, timeZone: string): string =>
  new Date(at).toLocaleString("sv-SE", { timeZone }).slice(0, 16).replace(" ", "T");

// ---- Request bodies ----

const id = z.number().int().positive();
const cents = z.number().int().min(0).max(MAX_CENTS);
const positiveCents = z.number().int().min(1).max(MAX_CENTS);
const note = z.string().trim().max(300).optional();
const reason = z.string().trim().min(3, "Enter a reason").max(300);
const pin = z.string().regex(/^\d{4}$/, "Enter the 4-digit PIN");
const idempotencyKey = z.uuid();

export const LoginBody = z.object({ username: z.string().trim().min(1).max(60), password: z.string().min(1).max(200) });
export const AdjustBody = z.object({
  type: z.enum(["add", "remove"]), amountCents: positiveCents, reason, idempotencyKey,
});
export const ClosePeriodBody = z.object({ periodId: id, expectedCents: z.number().int(), countedCents: cents, note });
export const OpenPeriodBody = z.object({ openingFloatCents: cents });
export const PlayerBody = z.object({
  phone: z.string().transform((s) => s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""))
    .pipe(z.string().regex(/^\d{10,15}$/, "Enter a full phone number")),
  firstName: z.string().trim().min(1, "Enter a first name").max(60),
  lastName: z.string().trim().min(1, "Enter a last name").max(60),
  email: z.union([z.literal("").transform(() => null), z.email("Enter a valid email")]).nullish(),
  password: z.union([z.literal("").transform(() => null), z.string().min(8, "Use at least 8 characters").max(200)]).nullish(),
  photo: z.string().regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/).max(200_000, "Photo is too large").nullish(),
});
export const PlayerStatusBody = z.object({ status: z.enum(["active", "blocked"]) });
export const WinSlipBody = z.object({
  slipNumber: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, "Enter the slip number"),
  machineId: id, amountCents: positiveCents,
});
export const VoidBody = z.object({ reason });
export const CreditBody = z.discriminatedUnion("source", [
  z.object({ source: z.literal("win_slip"), playerId: id, slipNumber: z.string().trim().toUpperCase().min(1, "Enter the slip number"), note, idempotencyKey }),
  z.object({ source: z.enum(["promotion", "correction"]), playerId: id, amountCents: positiveCents, note: reason, pin, idempotencyKey }),
]);
export const DebitBody = z.object({
  playerId: id,
  allocation: z.object({ lottery: cents, gift_card: cents, in_store: cents, replay: cents }),
  note, pin, idempotencyKey,
});
export const ReverseBody = z.object({ reason, idempotencyKey });
export const CheckInBody = z.object({ playerId: id.nullable() });
export const ReadingInput = z.object({
  number: z.number().int().min(1).max(999),
  cashInCents: cents, matchCents: cents.default(0), remoteInCents: cents.default(0),
  totalOutCents: cents, remoteOutCents: cents.default(0),
});
export const SaveScanBody = z.object({
  kind: z.enum(["bookkeeping", "dailies"]),
  reportedAt: z.iso.datetime({ offset: true }),
  readings: z.array(ReadingInput).min(1, "Add at least one machine").max(200)
    .refine((r) => new Set(r.map((x) => x.number)).size === r.length, "Each machine number can appear only once"),
});

// ---- Responses ----

export type Role = "cashier" | "manager";
export interface PeriodRef { id: number; code: string; openedAt: string; closedAt: string | null }
export interface Me {
  staff: { id: number; firstName: string; lastName: string; role: Role };
  store: { name: string; receiptName: string; timezone: string; currency: string; isDemo: boolean };
  period: PeriodRef | null;
}
export interface Machine {
  id: number; number: number; name: string; checkedIn: boolean;
  player: { id: number; name: string } | null; totalInCents: number; totalOutCents: number;
}
export interface MachineDetail extends Machine { winSlipsCents: number; lastSlip: string | null }
export interface ClosedPeriod extends PeriodRef {
  expectedCents: number; countedCents: number; previousLiabilityCents: number; currentLiabilityCents: number; note: string | null;
}
export interface Dashboard {
  period: PeriodRef;
  drawerCents: number; openingFloatCents: number; adjustmentsCents: number;
  previousLiabilityCents: number; currentLiabilityCents: number;
  winSlipsCents: number; redeemedCents: number; redemptions: Record<Category, number>;
  machines: Machine[];
  lastScan: ScanSummary | null;
}
export type Home = { open: true; dashboard: Dashboard } | { open: false; lastClosed: ClosedPeriod | null };
export interface InStoreRow {
  txId: number; time: string; machine: string | null; slip: string | null; player: string; amountCents: number; receipt: string;
}
export interface Player {
  id: number; cardNumber: string; firstName: string; lastName: string; phone: string; email: string | null;
  photo: string | null; status: "active" | "blocked"; balanceCents: number; createdAt: string;
}
export interface Transaction {
  id: number; receipt: string; period: string; time: string; kind: "credit" | "debit" | "reversal"; type: string;
  player: { id: number; name: string; cardNumber: string }; amountCents: number; balanceAfterCents: number;
  status: "completed" | "reversed"; note: string | null; slip: string | null; staff: string;
}
export interface TransactionDetail extends Transaction {
  allocation: Partial<Record<Category, number>>; currentBalanceCents: number; reversible: boolean; reversesReceipt: string | null;
}
export interface PlayerDetail extends Player { recent: Transaction[] }
export interface WinSlip {
  id: number; slipNumber: string; scannedAt: string; machine: string; machineNumber: number;
  player: { id: number; name: string } | null; amountCents: number; redeemedCents: number;
  status: "unassigned" | "credited" | "voided"; voidReason: string | null;
}
export interface Activity { period: PeriodRef | null; transactions: Transaction[]; slips: WinSlip[] }

export const REPORT_TYPES = ["bookkeeping", "dailies"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
const reportFigures = z.object({ remoteIn: cents, lottery: cents, giftCard: cents, replay: cents });
export type ReportFigures = z.output<typeof reportFigures>;
export const ReportEditBody = z.object({
  type: z.enum(REPORT_TYPES), from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), machineId: id,
  /** What the person saw before typing, so a figure that moved meanwhile isn't overwritten blindly. */
  was: z.object({ remoteIn: z.number().int(), lottery: z.number().int(), giftCard: z.number().int(), replay: z.number().int() }).partial(),
  /** Only the figures that were changed. */
  now: reportFigures.partial(),
  /** The machine the remote in came from, null for none. Left out when it wasn't changed. */
  remoteFromId: id.nullish(),
});
export interface BookkeepingRow {
  /** Null on the total and on redemptions that belong to no machine. */
  machineId: number | null;
  /** The machine this row's remote in was taken from, when somebody chose one. */
  remoteFromId: number | null;
  machine: string; cashIn: number; match: number; remoteIn: number; totalIn: number; totalOut: number; remoteOut: number;
  lottery: number; giftCard: number; inStore: number; replay: number; notRedeemed: number;
}
export interface BookkeepingReport { type: ReportType; from: string; to: string; period: string | null; rows: BookkeepingRow[]; total: BookkeepingRow }

/** `cents` is null when the amount could not be read, so it must be typed in before saving. */
export interface DetectedValue { cents: number | null; confidence: number }
export interface DetectedReading {
  number: number; cashIn: DetectedValue; match: DetectedValue; remoteIn: DetectedValue; totalOut: DetectedValue; remoteOut: DetectedValue;
}
export interface DetectedReceipt {
  kind: ReportType; confidence: number; serial: string | null; printedAt: string | null;
  printedTotalCents: number | null; readings: DetectedReading[];
}
export interface ScanDraft { id: number; detected: DetectedReceipt; knownMachines: number[] }
/** The draft after another photo of the same receipt was added. `above` when that photo is the top part. */
export interface ScanPart { detected: DetectedReceipt; above: boolean }
export interface ScanSummary {
  id: number; reference: string; kind: ReportType; reportedAt: string; machines: number; totalInCents: number; totalOutCents: number;
}
export interface SlipRead { slipNumber: string | null; machineNumber: number | null; amountCents: number | null }

/** Below this OCR confidence (0–100) a value is highlighted for a person to check. */
export const LOW_CONFIDENCE = 80;
