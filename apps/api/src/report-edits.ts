import type { ReportEditBody } from "@suncma/shared";
import type { z } from "zod";
import { one, rows } from "./db.ts";
import { badRequest, conflict, notFound } from "./errors.ts";
import { type Ctx, locked } from "./ledger.ts";
import { bookkeeping } from "./queries.ts";

const COLUMN = { remoteIn: "remote_in", lottery: "lottery", giftCard: "gift_card", replay: "replay" } as const;

/** Corrects one machine's row of a report. Its remote in may name the machine the money came from, which then shows it as replay. */
export function editReport(ctx: Ctx, b: z.output<typeof ReportEditBody>): Promise<void> {
  return locked(ctx, async (tx) => {
    const { storeId } = ctx.staff;
    const from = new Date(b.from), to = new Date(b.to);
    const at = to < ctx.now ? to : ctx.now;
    if (at < from) throw badRequest("This report hasn't started yet, so there is nothing to correct");
    const period = await one<{ id: number }>(tx,
      "SELECT id FROM periods WHERE store_id = $1 AND opened_at <= $2 ORDER BY number DESC LIMIT 1", [storeId, at]);
    if (!period) throw badRequest("No period was open during this report");
    const row = (await bookkeeping(tx, storeId, b.type, from, to)).rows.find((r) => r.machineId === b.machineId);
    if (!row) throw notFound("That machine");
    const changed = (Object.keys(COLUMN) as (keyof typeof COLUMN)[]).filter((k) => b.now[k] !== undefined);
    if (changed.some((k) => row[k] !== b.was[k])) throw conflict("A figure changed while you were editing. Check the new value and try again.", "figure_changed");

    const add = (periodId: number, machineId: number, field: string, amount: number, forMachine: number | null = null) => amount === 0 ? null :
      rows(tx, `INSERT INTO report_edits (store_id, period_id, kind, machine_id, field, for_machine_id, amount_cents, at, created_by, created_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [storeId, periodId, b.type, machineId, field, forMachine, amount, at, ctx.staff.id, ctx.now]);
    for (const k of changed) await add(period.id, b.machineId, COLUMN[k], b.now[k]! - row[k]);
    if (b.now.remoteIn === undefined && b.remoteFromId === undefined) return;

    const remoteIn = b.now.remoteIn ?? row.remoteIn;
    const source = b.remoteFromId === undefined ? row.remoteFromId : b.remoteFromId;
    if (source !== null && !(await one(tx, "SELECT 1 FROM machines WHERE id = $1 AND store_id = $2", [source, storeId]))) throw notFound("That machine");
    const links = await rows<{ machine_id: number; period_id: number; amount: number }>(tx,
      `SELECT machine_id, period_id, SUM(amount_cents) AS amount FROM report_edits
       WHERE store_id = $1 AND kind = $2 AND field = 'linked_replay' AND for_machine_id = $3 AND at BETWEEN $4 AND $5
       GROUP BY machine_id, period_id HAVING SUM(amount_cents) <> 0`, [storeId, b.type, b.machineId, from, to]);
    for (const l of links) await add(l.period_id, l.machine_id, "linked_replay", -l.amount, b.machineId);
    if (source !== null) await add(period.id, source, "linked_replay", remoteIn, b.machineId);
  });
}
