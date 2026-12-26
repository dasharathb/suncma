/** Demo data that reproduces the figures in the SunCMA screen designs, posted through the real ledger code. */
import { randomUUID } from "node:crypto";
import { type Category, zonedToInstant } from "@suncma/shared";
import { hashSecret, type Staff } from "./auth.ts";
import { type Db, one, rows } from "./db.ts";
import * as ledger from "./ledger.ts";

export const DEMO = { username: "jd", password: "suncma-demo", pin: "2468", cashier: "sam" };
const TIMEZONE = "America/New_York";

const storeTime = (date: string, time: string) => zonedToInstant(date, time, TIMEZONE);

export async function seed(db: Db, dateOverride = process.env.SEED_DATE): Promise<void> {
  if (await one(db, "SELECT 1 FROM stores")) throw new Error("The database already has data. Run db:reset to start over.");

  // The demo morning ends at noon, so before noon use yesterday to keep every entry in the past.
  const today = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  const noonPassed = storeTime(today(new Date()), "12:00") <= new Date();
  const day = dateOverride ?? today(new Date(Date.now() - (noonPassed ? 0 : 86_400_000)));
  const before = new Date(`${day}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const dayBefore = before.toISOString().slice(0, 10);

  const storeId = (await one<{ id: number }>(db,
    `INSERT INTO stores (name, receipt_name, timezone, is_demo, next_receipt, next_card)
     VALUES ('Northpoint Counter', 'Northpoint', $1, true, 48, 1042) RETURNING id`, [TIMEZONE]))!.id;
  const passwordHash = await hashSecret(DEMO.password);
  const pinHash = await hashSecret(DEMO.pin);
  const addStaff = async (username: string, first: string, last: string, role: Staff["role"]): Promise<Staff> => ({
    id: (await one<{ id: number }>(db,
      `INSERT INTO staff (store_id, username, first_name, last_name, role, password_hash, pin_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [storeId, username, first, last, role, passwordHash, pinHash]))!.id,
    storeId, firstName: first, lastName: last, role,
  });
  const staff = await addStaff(DEMO.username, "Jamie", "Doyle", "manager");
  await addStaff(DEMO.cashier, "Sam", "Reyes", "cashier");

  const at = (time: string, date = day): ledger.Ctx => ({ db, staff, now: storeTime(date, time) });
  const names = ["Atlas", "Nova", "Orbit", "Vertex", "Pulse", "Drift", "Solis", "Halo", "Echo"];
  const machine: number[] = [0];
  for (const [i, name] of names.entries())
    machine.push((await one<{ id: number }>(db, "INSERT INTO machines (store_id, number, name) VALUES ($1,$2,$3) RETURNING id", [storeId, i + 1, name]))!.id);

  // The day before: P-023, which leaves $120.00 owed.
  await rows(db, `INSERT INTO periods (store_id, number, opened_at, opened_by, opening_float_cents) VALUES ($1, 23, $2, $3, 180000)`,
    [storeId, storeTime(dayBefore, "09:00"), staff.id]);
  const slip = (time: string, number: string, m: number, dollars: number, date = day) =>
    ledger.addSlip(at(time, date), { slipNumber: number, machineId: machine[m]!, amountCents: dollars * 100 });
  const credit = (time: string, playerId: number, slipNumber: string, date = day, note?: string) =>
    ledger.creditFromSlip(at(time, date), { playerId, slipNumber, note, idempotencyKey: randomUUID() });
  const debit = (time: string, playerId: number, a: Partial<Record<Category, number>>, note?: string) =>
    ledger.debit(at(time), {
      playerId, note, idempotencyKey: randomUUID(),
      allocation: { lottery: (a.lottery ?? 0) * 100, gift_card: (a.gift_card ?? 0) * 100, in_store: (a.in_store ?? 0) * 100, replay: (a.replay ?? 0) * 100 },
    });
  const person = (time: string, date: string, firstName: string, lastName: string, phone: string) =>
    ledger.createPlayer(at(time, date), { firstName, lastName, phone, email: `${firstName}.${lastName}@example.test`.toLowerCase() });

  const avery = await person("09:10", dayBefore, "Avery", "Morgan", "2025550104");
  const jordan = await person("09:20", dayBefore, "Jordan", "Brooks", "2025550105");
  const riley = await person("09:30", dayBefore, "Riley", "Chen", "2025550106");
  const morgan = await person("09:40", dayBefore, "Morgan", "Kim", "2025550107");
  await slip("14:05", "WS-24007", 1, 35, dayBefore);
  await credit("14:07", jordan, "WS-24007", dayBefore);
  await slip("15:12", "WS-24009", 8, 20, dayBefore);
  await credit("15:14", morgan, "WS-24009", dayBefore);
  await slip("16:40", "WS-24011", 6, 65, dayBefore); // never claimed
  const p23 = (await ledger.findOpenPeriod(db, storeId))!;
  await ledger.closePeriod(at("17:00", dayBefore), { periodId: p23.id, expectedCents: 180000, countedCents: 180000 });

  // The open period, P-024. Cash in, total out per machine come from one scanned report.
  await ledger.openPeriod(at("09:00"), 180000);
  const win = async (slipAt: string, creditAt: string, debitAt: string, who: number, no: string, m: number, dollars: number, a: Partial<Record<Category, number>>, note?: string) => {
    await slip(slipAt, no, m, dollars);
    await credit(creditAt, who, no);
    await debit(debitAt, who, a, note);
  };
  await win("10:26", "10:28", "10:30", morgan, "WS-24029", 8, 160, { in_store: 160 });
  await win("10:33", "10:34", "10:35", riley, "WS-24033", 1, 55, { lottery: 55 });
  await win("10:38", "10:39", "10:41", morgan, "WS-24036", 6, 65, { lottery: 65 });
  await win("10:44", "10:45", "10:47", jordan, "WS-24040", 5, 45, { gift_card: 45 });
  await win("10:50", "10:51", "10:53", riley, "WS-24044", 8, 45, { gift_card: 45 });
  await win("10:56", "10:57", "10:59", morgan, "WS-24048", 2, 35, { replay: 35 });
  await win("11:02", "11:03", "11:05", jordan, "WS-24051", 4, 25, { replay: 25 });
  await win("11:11", "11:12", "11:14", jordan, "WS-24053", 1, 155, { in_store: 155 });
  await slip("11:15", "WS-24055", 1, 120);
  await credit("11:16", jordan, "WS-24055");
  const add = (time: string, reason: string) =>
    ledger.adjustDrawer(at(time), { type: "add", amountCents: 10000, reason, idempotencyKey: randomUUID() });
  await add("11:20", "Change from the safe");
  await slip("11:26", "WS-24056", 7, 75);
  await credit("11:27", riley, "WS-24056");
  await debit("11:29", riley, { in_store: 45 });
  await add("11:35", "Additional change for counter");
  await slip("11:41", "WS-24057", 3, 70);
  await credit("11:42", avery, "WS-24057", day, "Verified ticket from Machine 03");
  await debit("11:47", avery, { lottery: 50, in_store: 20 }, "Split redemption at front counter");
  await slip("11:58", "WS-24058", 5, 90);

  const totals: [number, number][] = [[540, 220], [390, 140], [460, 280], [310, 120], [420, 210], [350, 170], [290, 130], [420, 250], [220, 110]];
  const scan = await one<{ id: number }>(db,
    `INSERT INTO scans (store_id, kind, detected, created_by, created_at) VALUES ($1, 'bookkeeping', '{"demo": true}', $2, $3) RETURNING id`,
    [storeId, staff.id, storeTime(day, "12:00")]);
  await ledger.saveScan(at("12:00"), scan!.id, {
    kind: "bookkeeping", reportedAt: storeTime(day, "12:00").toISOString(),
    readings: totals.map(([cashIn, out], i) => ({
      number: i + 1, cashInCents: cashIn * 100, matchCents: 0, remoteInCents: 0, totalOutCents: out * 100, remoteOutCents: 0,
    })),
  });

  for (const [m, player] of [[1, jordan], [3, avery], [4, riley], [6, morgan], [8, null]] as const)
    await rows(db, "UPDATE machines SET checked_in = true, checked_in_player_id = $2, checked_in_at = $3 WHERE id = $1",
      [machine[m], player, storeTime(day, "11:30")]);
}
