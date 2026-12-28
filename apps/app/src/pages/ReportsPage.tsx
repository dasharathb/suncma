import { type BookkeepingReport, type BookkeepingRow, type Home, type ReportFigures, type ReportType, formatMoney, instantToZoned, zonedToInstant } from "@suncma/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, LoaderCircle, Pencil, Printer, Share2, X } from "lucide-react";
import { useState } from "react";
import { get, isNative, put } from "../api";
import { useAction, useFormat, useHome, useMe } from "../hooks";
import { exportCsv, printOrShare } from "../output";
import { Button, Card, ErrorNotice, Loaded, Modal, Money, MoneyInput, PageHead, SelectField, TextField } from "../ui";

type Key = Exclude<keyof BookkeepingRow, "machine" | "machineId" | "remoteFromId">;
type Editable = keyof ReportFigures;
interface RowEdit { machineId: number; was: Partial<ReportFigures>; now: Partial<ReportFigures>; remoteFromId?: number | null }
type SaveRow = (e: RowEdit, done: () => void) => void;
const isEditable = (k: Key): k is Editable => k === "remoteIn" || k === "lottery" || k === "giftCard" || k === "replay";
const COLUMNS: { key: Key; label: string; on: boolean; fixed?: boolean }[] = [
  { key: "cashIn", label: "Cash in", on: true }, { key: "match", label: "Match", on: true }, { key: "remoteIn", label: "Remote in", on: true },
  { key: "totalIn", label: "Total in", on: true, fixed: true }, { key: "totalOut", label: "Total out", on: true }, { key: "remoteOut", label: "Remote out", on: false },
  { key: "lottery", label: "Lottery", on: true }, { key: "giftCard", label: "Gift cards", on: true }, { key: "inStore", label: "In-store", on: false },
  { key: "replay", label: "Replay", on: true }, { key: "notRedeemed", label: "Not yet redeemed", on: true },
];
const TYPES: Record<ReportType, string> = { bookkeeping: "Machine bookkeeping", dailies: "Dailies" };

export function ReportsPage() {
  const home = useHome();
  return <Loaded query={home}>{(h) => <Bookkeeping home={h} />}</Loaded>;
}

function Bookkeeping({ home }: { home: Home }) {
  const f = useFormat();
  // Starts on the open period up to now, or on the one just closed. One minute is added so the last entries are included.
  const [initial] = useState(() => {
    const p = home.open ? home.dashboard.period : home.lastClosed;
    const end = new Date(p?.closedAt ?? Date.now()).getTime() + 60_000;
    return {
      type: "bookkeeping" as ReportType,
      from: instantToZoned(p?.openedAt ?? new Date(Date.now() - 86_400_000), f.timeZone), to: instantToZoned(new Date(end), f.timeZone),
    };
  });
  const [form, setForm] = useState(initial);
  const [shown, setShown] = useState(initial);
  const [on, setOn] = useState(() => new Set(COLUMNS.filter((c) => c.on).map((c) => c.key)));
  const [preview, setPreview] = useState(false);
  const instant = (v: string) => zonedToInstant(v.slice(0, 10), v.slice(11, 16), f.timeZone).toISOString();
  const report = useQuery({
    queryKey: ["report", shown],
    queryFn: () => get<BookkeepingReport>(`/reports/bookkeeping?type=${shown.type}&from=${instant(shown.from)}&to=${instant(shown.to)}`),
    placeholderData: (p) => p,
  });
  const manager = useMe().staff.role === "manager";
  const edit = useAction((e: RowEdit) => put("/reports/bookkeeping", { ...e, type: shown.type, from: instant(shown.from), to: instant(shown.to) }));
  const save: SaveRow = (e, done) => edit.mutate(e, { onSuccess: done });
  const columns = COLUMNS.filter((c) => on.has(c.key));
  const toggle = (k: Key) => setOn((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const range = (r: BookkeepingReport) => (f.date(r.from) === f.date(r.to) ? `${f.clock(r.from)}–${f.clock(r.to)}` : `${f.dateTime(r.from)} – ${f.dateTime(r.to)}`);
  const machines = (r: BookkeepingReport) => r.rows.filter((x) => x.machine !== "No machine").length;
  return (
    <>
      <PageHead eyebrow="REPORTING" title="Bookkeeping" sub="Machine totals and redemption activity for the chosen time.">
        <Button kind="primary" icon={Printer} disabled={!report.data} onClick={() => setPreview(true)}>Print / export</Button>
      </PageHead>
      <Card>
        <form className="report-form" onSubmit={(e) => { e.preventDefault(); setShown(form); report.refetch(); }}>
          <SelectField label="Report type" value={form.type} onValue={(type) => setForm({ ...form, type })} options={TYPES} />
          <TextField label="From" type="datetime-local" required value={form.from} onValue={(from) => setForm({ ...form, from })} />
          <TextField label="To" type="datetime-local" required value={form.to} onValue={(to) => setForm({ ...form, to })} />
          <Button type="submit" kind="soft" icon={ArrowRight}>Show report</Button>
        </form>
        <div className="chips" role="group" aria-label="Columns">
          {COLUMNS.filter((c) => !c.fixed).map((c) => (
            <button type="button" key={c.key} className="chip" aria-pressed={on.has(c.key)} onClick={() => toggle(c.key)}>{on.has(c.key) ? <Check size={12} /> : <i />}{c.label}</button>
          ))}
        </div>
      </Card>
      {report.data && <ErrorNotice error={report.error} />}
      <Loaded query={report}>{(r) => (
        <section className="card flush">
          <div className="card-head pad"><h2 className="small">{r.type === "dailies" ? "Dailies totals" : "Machine totals"}</h2><small>{machines(r)} machines · {range(r)}</small></div>
          <ReportTable key={`${r.type} ${r.from} ${r.to}`} report={r} columns={columns} onSave={manager && !report.isPlaceholderData ? save : undefined} busy={edit.isPending} />
          {edit.error && <div className="pad"><ErrorNotice error={edit.error} /></div>}
          {manager && <p className="muted pad report-hint">Use the pencil to correct a row and the tick to save it. A remote in with a machine chosen beside it shows as that machine's replay. This changes reports only, not wallets or the drawer.</p>}
        </section>
      )}</Loaded>
      {preview && report.data && (() => {
        const r = report.data;
        const m = (c: number) => formatMoney(c);
        const lines: [string, string][] = [
          ["Machines", String(machines(r))], ["Cash in", m(r.total.cashIn)], ["Total out", m(r.total.totalOut)],
          ["Lottery / gift card / replay", [r.total.lottery, r.total.giftCard, r.total.replay].map(m).join(" / ")],
          ["In-store", m(r.total.inStore)], ["Not yet redeemed", m(r.total.notRedeemed)],
        ];
        return (
          <Modal wide title="Bookkeeping preview" onClose={() => setPreview(false)}
            footer={<>
              <Button onClick={() => exportCsv(r, columns, `suncma-${r.type}-${shown.from.slice(0, 10)}.csv`)}>Export CSV</Button>
              <Button kind="primary" icon={isNative ? Share2 : Printer} onClick={() => printOrShare(TYPES[r.type], lines)}>{isNative ? "Share report" : "Print report"}</Button>
            </>}>
            <div className="paper">
              <div className="paper-head"><h3>{TYPES[r.type]}</h3><span className="mono">{r.period}</span></div>
              <StoreLine text={f.date(r.from) === f.date(r.to) ? `${f.date(r.from)} · ${range(r)}` : range(r)} />
              <dl>{lines.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
              <div className="print-only"><ReportTable report={r} columns={columns} /></div>
              <small className="screen-only">Summary shown · the print and export include all {machines(r)} machine rows.</small>
            </div>
          </Modal>
        );
      })()}
    </>
  );
}

const StoreLine = ({ text }: { text: string }) => <p>{useMe().store.receiptName} · {text}</p>;

/** One row with its boxes open. Enter saves like the tick, Escape closes like the cross. */
function EditRow({ report, row, columns, busy, onSave, onClose }: {
  report: BookkeepingReport; row: BookkeepingRow; columns: typeof COLUMNS; busy: boolean; onSave: SaveRow; onClose: () => void;
}) {
  const [typed, setTyped] = useState<Partial<Record<Editable, number | null>>>({}); // null while it isn't a valid amount
  const [from, setFrom] = useState(row.remoteFromId);
  const changed = (Object.keys(typed) as Editable[]).filter((k) => typed[k] !== row[k]);
  const valid = changed.every((k) => typed[k] !== null);
  const save = () => {
    if (!valid || busy) return;
    if (!changed.length && from === row.remoteFromId) return onClose();
    onSave({
      machineId: row.machineId!, was: Object.fromEntries(changed.map((k) => [k, row[k]])), now: Object.fromEntries(changed.map((k) => [k, typed[k]])),
      ...(from === row.remoteFromId ? {} : { remoteFromId: from }),
    }, onClose);
  };
  const first = columns.find((c) => isEditable(c.key))?.key;
  return (
    <tr className="hl" onKeyDown={(e) => {
      if (e.key === "Escape" && !busy) onClose();
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) save();
    }}>
      <td>{row.machine}</td>
      {columns.map(({ key: k, label }) => (
        <td key={k}>{!isEditable(k) ? <Money cents={row[k]} /> : (
          <span className="amount-cell">
            <MoneyInput label={`${label}, ${row.machine}`} autoFocus={k === first} value={k in typed ? typed[k]! : row[k]} onValue={(v) => setTyped((t) => ({ ...t, [k]: v }))} />
            {k === "remoteIn" && (
              <select aria-label={`Remote in from, ${row.machine}`} value={from ?? ""} onChange={(e) => setFrom(Number(e.target.value) || null)}>
                <option value="">From…</option>
                {report.rows.filter((m) => m.machineId !== null).map((m) => <option key={m.machineId} value={m.machineId!}>{m.machine}</option>)}
              </select>
            )}
          </span>
        )}</td>
      ))}
      <td className="row-action"><span>
        <button type="button" className="icon-btn save" aria-label={`Save ${row.machine}`} title="Save" disabled={!valid || busy} onClick={save}>{busy ? <LoaderCircle size={18} className="spin" /> : <Check size={18} />}</button>
        <button type="button" className="icon-btn" aria-label={`Cancel ${row.machine}`} title="Cancel" disabled={busy} onClick={onClose}><X size={18} /></button>
      </span></td>
    </tr>
  );
}

/** With onSave it has an Action column, and one row at a time can be edited. */
function ReportTable({ report, columns, onSave, busy = false }: { report: BookkeepingReport; columns: typeof COLUMNS; onSave?: SaveRow; busy?: boolean }) {
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <div className="table-wrap"><table className="report">
      <thead><tr><th>Machine</th>{columns.map((c) => <th key={c.key} className={c.key === "notRedeemed" ? "narrow" : undefined}>{c.label}</th>)}{onSave && <th className="row-action">Action</th>}</tr></thead>
      <tbody>{report.rows.map((r) => (onSave && r.machineId !== null && r.machineId === editing
        ? <EditRow key={r.machine} report={report} row={r} columns={columns} busy={busy} onSave={onSave} onClose={() => setEditing(null)} />
        : (
          <tr key={r.machine}><td>{r.machine}</td>{columns.map((c) => <td key={c.key}><Money cents={r[c.key]} /></td>)}
            {onSave && <td className="row-action">{r.machineId !== null && <button type="button" className="icon-btn" aria-label={`Edit ${r.machine}`} title="Edit" disabled={editing !== null} onClick={() => setEditing(r.machineId)}><Pencil size={16} /></button>}</td>}
          </tr>
        )))}</tbody>
      <tfoot><tr><td>Total</td>{columns.map((c) => <td key={c.key}><Money cents={report.total[c.key]} /></td>)}{onSave && <td className="row-action" />}</tr></tfoot>
    </table></div>
  );
}
