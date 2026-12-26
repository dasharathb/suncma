import { CATEGORIES, CATEGORY_LABEL, type ClosedPeriod, type Dashboard, type InStoreRow, type Player, machineLabel } from "@suncma/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, LockKeyhole, LogOut, Plus, ScanLine, UserCheck } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { get, post } from "../api";
import { useAction, useFormat, useHome, useMachine, useMe, usePostingKey } from "../hooks";
import { Receipt } from "../Receipt";
import { Button, Card, ErrorNotice, Field, Hero, LinkButton, Loaded, Modal, Money, MoneyInput, NoteField, Notice, PageHead, Pill, PlayerPicker, Row, Rows, SelectField, TextField } from "../ui";

export function HomePage() {
  const home = useHome();
  return <Loaded query={home}>{(h) => (h.open ? <CashDesk d={h.dashboard} /> : <Closed last={h.lastClosed} />)}</Loaded>;
}

type Open = { kind: "machine"; id: number } | { kind: "inStore" | "adjust" | "close" | "report" } | { kind: "receipt"; id: number };

function CashDesk({ d }: { d: Dashboard }) {
  const f = useFormat();
  const me = useMe();
  const navigate = useNavigate();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const liability = d.previousLiabilityCents + d.currentLiabilityCents;
  const used = CATEGORIES.filter((c) => d.redemptions[c] > 0);
  return (
    <>
      <PageHead eyebrow={f.fullDate(new Date().toISOString()).toUpperCase()} title="Cash desk"
        sub={`Period ${d.period.code} · Open since ${f.date(d.period.openedAt) === f.date(new Date().toISOString()) ? "" : `${f.date(d.period.openedAt)}, `}${f.clock(d.period.openedAt)}`}>
        <Button kind="soft" icon={Plus} onClick={() => setOpen({ kind: "adjust" })}>Adjust drawer</Button>
        <Button kind="soft" icon={ScanLine} onClick={() => (d.lastScan ? setOpen({ kind: "report" }) : navigate("/scanner"))}>Scan report</Button>
        {me.staff.role === "manager" && <Button kind="primary" icon={LockKeyhole} onClick={() => setOpen({ kind: "close" })}>Close period</Button>}
      </PageHead>
      <div className="desk-top">
        <Hero className="drawer">
          <div className="drawer-main">
            <div><p className="eyebrow">CURRENT DRAWER</p><strong className="huge"><Money cents={d.drawerCents} /></strong><small>Cash on hand</small></div>
            <div><small>Anticipated drawer</small><strong className="large"><Money cents={d.drawerCents - liability} /></strong><small>After outstanding liabilities</small></div>
          </div>
          <div className="drawer-foot"><span>Opening float&ensp;<Money cents={d.openingFloatCents} /></span><span>Adjustments&ensp;<Money cents={d.adjustmentsCents} sign /></span></div>
        </Hero>
        <div className="tiles">
          {([["Previous liability", d.previousLiabilityCents], ["Current liability", d.currentLiabilityCents], ["Win slips", d.winSlipsCents], ["Total redeemed", d.redeemedCents]] as const)
            .map(([label, cents]) => <div className="tile" key={label}><small>{label}</small><strong><Money cents={cents} /></strong></div>)}
        </div>
      </div>
      <div className="cols">
        <Card title="Machines" sub={`${d.machines.length} machines · ${d.machines.filter((m) => m.checkedIn).length} checked in`}>
          <div className="machines">
            {d.machines.map((m) => (
              <button type="button" className="machine" key={m.id} onClick={() => setOpen({ kind: "machine", id: m.id })}>
                <Pill tone={m.checkedIn ? "good" : "idle"}>{m.checkedIn ? "Checked in" : "Available"}</Pill>
                <b>{machineLabel(m)}</b>
                <small><span>IN <Whole cents={m.totalInCents} /></span> <span>OUT <Whole cents={m.totalOutCents} /></span></small>
              </button>
            ))}
          </div>
          {d.machines.length === 0 && <p className="muted">Machines appear here after the first saved report scan.</p>}
        </Card>
        <Card title="Redemptions" action={<button type="button" className="text-link" onClick={() => setOpen({ kind: "inStore" })}>View in-store tickets <ArrowRight size={13} /></button>}>
          <p className="card-sub"><Money cents={d.redeemedCents} /> across {used.length} {used.length === 1 ? "category" : "categories"}</p>
          <div className="split-bar" aria-hidden>{used.map((c) => <i key={c} className={`cat-${c}`} style={{ flexGrow: d.redemptions[c] }} />)}</div>
          <Rows>{CATEGORIES.map((c) => (
            <div className="row" key={c}><dt><i className={`swatch cat-${c}`} />{CATEGORY_LABEL[c]}</dt><dd><Money cents={d.redemptions[c]} /></dd></div>
          ))}</Rows>
        </Card>
      </div>
      {open?.kind === "machine" && <MachineDialog id={open.id} period={d.period.code} onClose={close} />}
      {open?.kind === "inStore" && <InStoreDialog period={`Period ${d.period.code} · ${f.longDate(d.period.openedAt)}`} onClose={close} onReceipt={(id) => setOpen({ kind: "receipt", id })} />}
      {open?.kind === "receipt" && <Receipt id={open.id} onClose={() => setOpen({ kind: "inStore" })} />}
      {open?.kind === "adjust" && <AdjustDialog drawer={d.drawerCents} onClose={close} />}
      {open?.kind === "close" && <CloseDialog d={d} onClose={close} />}
      {open?.kind === "report" && d.lastScan && (
        <Modal title="Scan period report" sub={`Latest report scanned for period ${d.period.code}.`} onClose={close}
          footer={<><LinkButton to="/scanner" icon={ScanLine}>Scan new report</LinkButton><LinkButton to="/reports" kind="primary" icon={ArrowRight}>Open bookkeeping</LinkButton></>}>
          <Notice>Scan complete · {d.lastScan.reference}</Notice>
          <Rows>
            <Row label="Report time">{f.dateTime(d.lastScan.reportedAt)}</Row><Row label="Machines found">{d.lastScan.machines}</Row>
            <Row label="Total in"><Money cents={d.lastScan.totalInCents} /></Row><Row label="Total out"><Money cents={d.lastScan.totalOutCents} /></Row>
          </Rows>
        </Modal>
      )}
    </>
  );
}

const Whole = ({ cents }: { cents: number }) => <>${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}</>;

function MachineDialog({ id, period, onClose }: { id: number; period: string; onClose: () => void }) {
  const machine = useMachine(id);
  const [choosing, setChoosing] = useState(false);
  const [player, setPlayer] = useState<Player | null>(null);
  const checkIn = useAction((playerId: number | null) => post(`/machines/${id}/check-in`, { playerId }), () => setChoosing(false));
  const checkOut = useAction(() => post(`/machines/${id}/check-out`));
  const m = machine.data;
  return (
    <Modal wide title={m ? machineLabel(m) : "Machine"} sub={m && `Period ${period} · ${m.checkedIn ? "Checked in" : "Available"}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Close</Button>{m && <LinkButton to={`/slips?machine=${m.number}`} kind="primary" icon={ArrowRight}>View win slips</LinkButton>}</>}>
      <Loaded query={machine}>{(m) => (
        <>
          <div className="tiles three">
            {([["Total in", m.totalInCents], ["Total out", m.totalOutCents], ["Win slips", m.winSlipsCents]] as const)
              .map(([l, c]) => <div className="tile" key={l}><small>{l}</small><strong><Money cents={c} /></strong></div>)}
          </div>
          <Rows>
            <Row label="Current check-in">{m.checkedIn ? m.player?.name ?? "Guest" : "None"}</Row>
            <Row label="Last win slip" mono>{m.lastSlip ?? "None"}</Row>
          </Rows>
          {choosing && (
            <div className="inline-form">
              <PlayerPicker value={player} onPick={setPlayer} />
              <Button kind="primary" disabled={!player} busy={checkIn.isPending} onClick={() => checkIn.mutate(player!.id)}>Check in</Button>
              <Button onClick={() => checkIn.mutate(null)} disabled={checkIn.isPending}>Guest</Button>
            </div>
          )}
          <ErrorNotice error={checkIn.error ?? checkOut.error} />
          {!choosing && (m.checkedIn
            ? <Button kind="soft" icon={LogOut} busy={checkOut.isPending} onClick={() => checkOut.mutate(undefined)}>Check out</Button>
            : <Button kind="soft" icon={UserCheck} onClick={() => setChoosing(true)}>Check in a player</Button>)}
        </>
      )}</Loaded>
    </Modal>
  );
}

function InStoreDialog({ period, onClose, onReceipt }: { period: string; onClose: () => void; onReceipt: (id: number) => void }) {
  const f = useFormat();
  const list = useQuery({ queryKey: ["in-store"], queryFn: () => get<InStoreRow[]>("/redemptions/in-store") });
  return (
    <Modal wide title="In-store redemptions" sub={period} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <Loaded query={list}>{(rows) => (
        <>
          <div className="table-wrap"><table className="compact">
            <thead><tr><th>Time</th><th>Machine</th><th>Slip</th><th>Player</th><th>Amount</th><th className="end">Receipt</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={`${r.txId}-${r.slip}`}><td>{f.time(r.time)}</td><td>{r.machine ?? "–"}</td><td className="mono">{r.slip ?? "–"}</td><td>{r.player}</td><td><Money cents={r.amountCents} /></td>
                <td className="end"><button type="button" className="text-link" onClick={() => onReceipt(r.txId)}>{r.receipt}</button></td></tr>
            ))}</tbody>
          </table></div>
          {rows.length === 0 && <Notice>No in-store redemptions yet.</Notice>}
          <Rows><Row label="In-store total" strong><Money cents={rows.reduce((s, r) => s + r.amountCents, 0)} /></Row></Rows>
        </>
      )}</Loaded>
    </Modal>
  );
}

function AdjustDialog({ drawer, onClose }: { drawer: number; onClose: () => void }) {
  const [type, setType] = useState<"add" | "remove">("add");
  const [amount, setAmount] = useState<number | null>(0);
  const [reason, setReason] = useState("");
  const idempotencyKey = usePostingKey({ type, amount, reason });
  const save = useAction(() => post("/drawer/adjustments", { type, amountCents: amount, reason, idempotencyKey }), onClose);
  return (
    <Modal title="Adjust drawer" sub="Record an adjustment to the cash drawer for the open period." onClose={onClose} busy={save.isPending}
      footer={<><Button onClick={onClose} disabled={save.isPending}>Cancel</Button><Button kind="primary" icon={Check} busy={save.isPending} disabled={!amount || reason.trim().length < 3} onClick={() => save.mutate(undefined)}>Save adjustment</Button></>}>
      <div className="grid2">
        <SelectField label="Adjustment type" value={type} onValue={setType} options={{ add: "Add cash", remove: "Remove cash" }} />
        <Field label="Amount">{(id) => <MoneyInput id={id} value={amount} onValue={setAmount} />}</Field>
      </div>
      <TextField label="Reason" value={reason} onValue={setReason} maxLength={300} />
      <Rows><Row label="Drawer after adjustment" strong><Money cents={drawer + (type === "add" ? 1 : -1) * (amount ?? 0)} /></Row></Rows>
      <ErrorNotice error={save.error} />
    </Modal>
  );
}

function CloseDialog({ d, onClose }: { d: Dashboard; onClose: () => void }) {
  const [counted, setCounted] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const variance = counted === null ? null : counted - d.drawerCents;
  const save = useAction(() => post("/periods/close", { periodId: d.period.id, expectedCents: d.drawerCents, countedCents: counted, note: note || undefined }), onClose);
  return (
    <Modal title="Close period" sub={`Count the drawer and review any variance before closing ${d.period.code}.`} onClose={onClose} busy={save.isPending}
      footer={<><Button onClick={onClose} disabled={save.isPending}>Cancel</Button><Button kind="primary" icon={LockKeyhole} busy={save.isPending} disabled={variance === null || (variance !== 0 && note.trim() === "")} onClick={() => save.mutate(undefined)}>Confirm close</Button></>}>
      <Rows><Row label="Expected cash on hand"><Money cents={d.drawerCents} /></Row></Rows>
      <div className="grid2">
        <Field label="Counted cash">{(id) => <MoneyInput id={id} value={counted} onValue={setCounted} autoFocus />}</Field>
        <Field label="Variance">{(id) => <output id={id} className="readout">{variance === null ? "–" : <Money cents={variance} sign />}</output>}</Field>
      </div>
      {!!variance && <NoteField label="Explain the variance" value={note} onValue={setNote} />}
      <Notice>Outstanding liabilities · <Money cents={d.previousLiabilityCents + d.currentLiabilityCents} /> carried into the next period.</Notice>
      <ErrorNotice error={save.error} />
    </Modal>
  );
}

function Closed({ last }: { last: ClosedPeriod | null }) {
  const f = useFormat();
  const me = useMe();
  const [float, setFloat] = useState<number | null>(last?.countedCents ?? 0);
  const open = useAction(() => post("/periods/open", { openingFloatCents: float }));
  const variance = last ? last.countedCents - last.expectedCents : 0;
  return (
    <>
      <PageHead eyebrow={f.fullDate(last?.closedAt ?? new Date().toISOString()).toUpperCase()} title={last ? "Period closed" : "Open the first period"}
        sub={last ? `Period ${last.code} · ${f.date(last.openedAt) === f.date(last.closedAt!) ? `${f.clock(last.openedAt)}–${f.clock(last.closedAt!)}` : `${f.dateTime(last.openedAt)} – ${f.dateTime(last.closedAt!)}`}` : "Count the drawer to start."}>
        {last && <LinkButton to="/reports" kind="primary" icon={ArrowRight}>Open bookkeeping</LinkButton>}
      </PageHead>
      {last && (
        <>
          <Notice kind={variance ? "warn" : "good"}>Period {last.code} closed · {variance ? <>Drawer is {variance < 0 ? "short" : "over"} by <Money cents={Math.abs(variance)} />. {last.note}</> : "Drawer reconciled."}</Notice>
          <div className="cols">
            <Card title="Drawer reconciliation"><Rows>
              <Row label="Expected cash"><Money cents={last.expectedCents} /></Row><Row label="Counted cash"><Money cents={last.countedCents} /></Row>
              <Row label="Variance" strong><Money cents={variance} sign /></Row>
            </Rows></Card>
            <Card title="Liability carried forward"><Rows>
              <Row label="Previous liability"><Money cents={last.previousLiabilityCents} /></Row><Row label="Current liability"><Money cents={last.currentLiabilityCents} /></Row>
              <Row label="Total carried forward" strong><Money cents={last.previousLiabilityCents + last.currentLiabilityCents} /></Row>
            </Rows></Card>
          </div>
        </>
      )}
      <Card title={last ? "Open the next period" : "Opening drawer"} sub="Wallets, slips and the drawer stay locked until a period is open.">
        {me.staff.role === "manager" ? (
          <div className="inline-form">
            <Field label="Opening float">{(id) => <MoneyInput id={id} value={float} onValue={setFloat} />}</Field>
            <Button kind="primary" icon={Plus} disabled={float === null} busy={open.isPending} onClick={() => open.mutate(undefined)}>Open period</Button>
          </div>
        ) : <p className="muted">Ask a manager to open the next period.</p>}
        <ErrorNotice error={open.error} />
      </Card>
    </>
  );
}
