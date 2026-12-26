import { type Player, type SlipRead, type WinSlip, machineLabel } from "@suncma/shared";
import { ArrowRight, Camera, Check, ScanLine, Search, X } from "lucide-react";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { post } from "../api";
import { PhotoButton } from "../Camera";
import { useAction, useDebounced, useFormat, useMachines, useMe, usePlayer, useSlips } from "../hooks";
import { Button, ErrorNotice, Field, Loaded, Modal, Money, MoneyInput, Notice, PageHead, Pill, PlayerPicker, Row, Rows, SelectField, TextField } from "../ui";

const STATUS = { unassigned: ["warn", "Unassigned"], credited: ["good", "Credited"], voided: ["idle", "Voided"] } as const;

export function SlipTable({ list, onOpen }: { list: WinSlip[]; onOpen: (s: WinSlip) => void }) {
  const f = useFormat();
  return (
    <div className="table-wrap"><table>
      <thead><tr><th>Slip</th><th className="wide-only">Scanned</th><th className="wide-only">Machine</th><th>Player</th><th>Amount</th><th className="wide-only">Status</th><th className="end">Action</th></tr></thead>
      <tbody>{list.map((s) => (
        <tr key={s.id}>
          <td className="mono">{s.slipNumber}</td><td className="wide-only" title={f.date(s.scannedAt)}>{f.date(s.scannedAt) === f.date(new Date().toISOString()) ? "" : `${f.date(s.scannedAt).slice(0, 6)}, `}{f.time(s.scannedAt)}</td><td className="wide-only">{s.machine}</td>
          <td>{s.player?.name ?? "Unassigned"}</td><td><Money cents={s.amountCents} /></td>
          <td className="wide-only"><Pill tone={STATUS[s.status][0]}>{STATUS[s.status][1]}</Pill></td>
          <td className="end"><button type="button" className="text-link" aria-label={`${s.status === "unassigned" ? "Review" : "View"} ${s.slipNumber}`} onClick={() => onOpen(s)}>{s.status === "unassigned" ? "Review" : "View slip"}</button></td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

export function SlipsPage() {
  const [params, setParams] = useSearchParams();
  const machine = Number(params.get("machine")) || null;
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | WinSlip["status"]>("");
  const slips = useSlips(useDebounced(q), status);
  const [open, setOpen] = useState<WinSlip | null>(null);
  const [adding, setAdding] = useState(false);
  const me = useMe();
  return (
    <>
      <PageHead eyebrow="TICKETS" title="Win slips" sub="Review scanned tickets and see where each win was posted.">
        <Button kind="primary" icon={ScanLine} onClick={() => setAdding(true)} disabled={!me.period}>Scan win slip</Button>
      </PageHead>
      <div className="filters">
        <label className="search"><Search size={16} /><input placeholder="Search slip number or player" aria-label="Search slip number or player" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {machine && <Button icon={X} onClick={() => setParams({})}>Machine {String(machine).padStart(2, "0")}</Button>}
        <SelectField label="Status" value={status} onValue={setStatus} options={{ "": "All statuses", unassigned: "Unassigned", credited: "Credited", voided: "Voided" }} />
      </div>
      <Loaded query={slips}>{(all) => {
        const list = machine ? all.filter((s) => s.machineNumber === machine) : all;
        return list.length ? <div className="card flush"><SlipTable list={list} onOpen={setOpen} /></div> : <Notice>No win slips match.</Notice>;
      }}</Loaded>
      {adding && <AddSlip onClose={() => setAdding(false)} onAdded={(s) => { setAdding(false); setOpen(s); }} />}
      {open && <SlipDialog slip={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function SlipDialog({ slip, onClose }: { slip: WinSlip; onClose: () => void }) {
  const f = useFormat();
  const me = useMe();
  const navigate = useNavigate();
  const [player, setPlayer] = useState<Player | null>(null);
  const owner = usePlayer(slip.player?.id ?? null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const voidSlip = useAction(() => post(`/win-slips/${slip.id}/void`, { reason }), onClose);
  const mine = slip.status === "unassigned";
  return (
    <Modal title={mine ? "Review win slip" : "Win slip"} sub={`${f.date(slip.scannedAt)} · ${f.time(slip.scannedAt)} · ${slip.machine}`} onClose={onClose}
      footer={voiding
        ? <><Button onClick={() => setVoiding(false)}>Keep slip</Button><Button kind="warn" busy={voidSlip.isPending} disabled={reason.trim().length < 3} onClick={() => voidSlip.mutate(undefined)}>Void slip</Button></>
        : <>
          {mine && me.staff.role === "manager" && <Button onClick={() => setVoiding(true)}>Void</Button>}
          <Button onClick={onClose}>{mine ? "Back to Win Slips" : "Close"}</Button>
          {mine && <Button kind="primary" icon={ArrowRight} disabled={!player || !me.period} onClick={() => navigate(`/credit?player=${player!.id}&slip=${slip.slipNumber}`)}>Continue to credit</Button>}
          {slip.player && owner.data && <Button kind="primary" icon={ArrowRight} onClick={() => navigate(`/players/${slip.player!.id}`)}>Open card</Button>}
        </>}>
      <Rows>
        <Row label="Slip" mono>{slip.slipNumber}</Row><Row label="Win amount"><Money cents={slip.amountCents} /></Row>
        <Row label="Already redeemed"><Money cents={slip.redeemedCents} /></Row>
        {mine ? <Row label="Available to credit" strong><Money cents={slip.amountCents} /></Row>
          : slip.status === "voided" ? <Row label="Voided">{slip.voidReason}</Row>
          : <Row label="Left in wallet" strong><Money cents={slip.amountCents - slip.redeemedCents} /></Row>}
        {slip.player && <Row label="Credited to">{slip.player.name}</Row>}
      </Rows>
      {mine && !voiding && <PlayerPicker label="Assign to player" value={player} onPick={setPlayer} />}
      {voiding && <TextField label="Why is this slip being voided?" value={reason} onValue={setReason} maxLength={300} autoFocus />}
      <ErrorNotice error={voidSlip.error} />
    </Modal>
  );
}

function AddSlip({ onClose, onAdded }: { onClose: () => void; onAdded: (s: WinSlip) => void }) {
  const machines = useMachines();
  const [slipNumber, setSlipNumber] = useState("");
  const [machineId, setMachineId] = useState("");
  const [amount, setAmount] = useState<number | null>(0);
  const read = useAction((photo: Blob) => post<SlipRead>("/win-slips/read", photo), (r) => {
    if (r.slipNumber) setSlipNumber(r.slipNumber);
    if (r.amountCents) setAmount(r.amountCents);
    const m = machines.data?.find((x) => x.number === r.machineNumber);
    if (m) setMachineId(String(m.id));
  });
  const save = useAction(() => post<WinSlip>("/win-slips", { slipNumber, machineId: Number(machineId), amountCents: amount }), onAdded);
  const found = read.data && [read.data.slipNumber, read.data.machineNumber, read.data.amountCents].filter((v) => v !== null).length;
  return (
    <Modal title="Scan win slip" sub="Take a photo to fill this in, or type it from the slip." onClose={onClose} busy={save.isPending}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" icon={Check} busy={save.isPending} disabled={slipNumber.trim().length < 3 || !machineId || !amount} onClick={() => save.mutate(undefined)}>Add slip</Button></>}>
      <PhotoButton icon={Camera} busy={read.isPending} onPhoto={(p) => read.mutate(p)}>{read.isPending ? "Reading the slip" : "Take a photo"}</PhotoButton>
      {found !== undefined && <Notice kind={found === 3 ? "good" : "warn"}>{found === 3 ? "Check these against the slip before adding it." : `${found} of 3 details were readable. Fill in the rest.`}</Notice>}
      <TextField label="Slip number" value={slipNumber} onValue={(v) => setSlipNumber(v.toUpperCase())} placeholder="WS-00000" autoCapitalize="characters" autoComplete="off" />
      <div className="grid2">
        <SelectField label="Machine" value={machineId} onValue={setMachineId} options={Object.fromEntries([["", "Choose"], ...(machines.data ?? []).map((m) => [String(m.id), machineLabel(m)])])} />
        <Field label="Win amount">{(id) => <MoneyInput id={id} value={amount} onValue={setAmount} />}</Field>
      </div>
      <ErrorNotice error={read.error ?? save.error} />
    </Modal>
  );
}
