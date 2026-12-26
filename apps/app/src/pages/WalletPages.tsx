import { CATEGORIES, CATEGORY_LABEL, type Category, type CreditSource, SOURCE_LABEL, type TransactionDetail, formatMoney } from "@suncma/shared";
import { ArrowLeft, ArrowRight, Check, Delete, LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { post } from "../api";
import { useAction, useDebounced, useMe, usePlayer, usePostingKey, useSlips } from "../hooks";
import { Button, Card, ErrorNotice, Field, LinkButton, Modal, Money, MoneyInput, NoteField, Notice, PageHead, PlayerPicker, Row, Rows, SelectField, TextField, WalletCard } from "../ui";

function useChosenPlayer() {
  const [params, setParams] = useSearchParams();
  const id = Number(params.get("player")) || null;
  const player = usePlayer(id);
  return {
    params, player: id ? player.data : null, error: player.error,
    choose: (next: number) => setParams((p) => { p.set("player", String(next)); return p; }, { replace: true }),
  };
}

const NoPeriod = () => (useMe().period ? null : <Notice kind="warn">No period is open, so nothing can be posted. Open the next period from Home.</Notice>);

export function CreditPage() {
  const { params, player, error, choose } = useChosenPlayer();
  const me = useMe();
  const navigate = useNavigate();
  const [source, setSource] = useState<CreditSource>("win_slip");
  const [slipNumber, setSlip] = useState(params.get("slip") ?? "");
  const [amount, setAmount] = useState<number | null>(0);
  const [note, setNote] = useState("");
  const [approving, setApproving] = useState(false);
  const fromSlip = source === "win_slip";
  const wanted = useDebounced(slipNumber.trim().toUpperCase());
  const slips = useSlips(wanted, "");
  const slip = fromSlip && wanted ? slips.data?.find((s) => s.slipNumber === wanted && s.status !== "voided") : undefined;
  const cents = fromSlip ? (slip?.status === "unassigned" ? slip.amountCents : 0) : amount;
  const form = { source, playerId: player?.id, note: note.trim() || undefined, ...(fromSlip ? { slipNumber: wanted } : { amountCents: amount }) };
  const idempotencyKey = usePostingKey(form);
  const save = useAction((pin: string | undefined) => post<TransactionDetail>("/wallet/credits", { ...form, pin, idempotencyKey }),
    (t) => navigate(`/players/${t.player.id}`));
  const ready = !!player && player.status === "active" && !!cents && !!me.period && (fromSlip || note.trim().length >= 3);
  const back = params.get("slip") ? { to: "/slips", label: "Back to Win Slips" } : player ? { to: `/players/${player.id}`, label: "Back to card" } : null;
  return (
    <>
      <PageHead eyebrow="WALLET MOVEMENT" title="Credit wallet" sub="Review the credit before posting it to the player wallet.">
        {back && <LinkButton to={back.to} icon={ArrowLeft}>{back.label}</LinkButton>}
      </PageHead>
      <NoPeriod />
      <div className="cols">
        <Card title="Credit details">
          <PlayerPicker value={player} onPick={(p) => choose(p.id)} />
          <div className="grid2">
            <SelectField label="Credit source" value={source} onValue={setSource} options={SOURCE_LABEL} />
            {fromSlip && <TextField label="Slip number" value={slipNumber} onValue={setSlip} placeholder="WS-00000" autoCapitalize="characters" autoComplete="off" />}
          </div>
          <Field label="Credit amount" hint={fromSlip ? "Taken from the slip" : undefined}>{(id) => <MoneyInput id={id} big value={cents} onValue={setAmount} readOnly={fromSlip} />}</Field>
          {fromSlip && wanted && slips.data && !slips.isPlaceholderData && !slip && <Notice kind="warn">Slip {wanted} hasn't been scanned. Add it from Win Slips first.</Notice>}
          {slip?.status === "credited" && !save.isSuccess && <Notice kind="warn">Slip {wanted} was already credited to {slip.player?.name}.</Notice>}
          <NoteField label={fromSlip ? "Note (optional)" : "Reason for this credit"} value={note} onValue={setNote} />
        </Card>
        <div className="stack">
          <WalletCard player={player} />
          <Card title="Credit summary">
            <Rows>
              <Row label="Current balance"><Money cents={player?.balanceCents ?? 0} /></Row><Row label="Credit" tone="good"><Money cents={cents ?? 0} sign /></Row>
              <Row label="Balance after posting" strong><Money cents={(player?.balanceCents ?? 0) + (cents ?? 0)} /></Row>
            </Rows>
            {!approving && <ErrorNotice error={error ?? save.error} />}
            <Button kind="primary" className="full" icon={fromSlip ? Check : ArrowRight} disabled={!ready} busy={save.isPending} onClick={() => (fromSlip ? save.mutate(undefined) : setApproving(true))}>{fromSlip ? "Post credit" : "Review credit"}</Button>
          </Card>
        </div>
      </div>
      {approving && <PinDialog title="Approve credit" sub={`Enter your staff PIN to post the ${formatMoney(cents ?? 0)} credit for ${player!.firstName} ${player!.lastName}.`}
        error={save.error} busy={save.isPending} onApprove={(pin) => save.mutate(pin)} onClose={() => { setApproving(false); save.reset(); }} />}
    </>
  );
}

const ORDER: Category[] = ["lottery", "gift_card", "in_store", "replay"];

export function DebitPage() {
  const { player, error, choose } = useChosenPlayer();
  const me = useMe();
  const navigate = useNavigate();
  const [split, setSplit] = useState<Record<Category, number | null>>({ lottery: 0, gift_card: 0, in_store: 0, replay: 0 });
  const [note, setNote] = useState("");
  const [approving, setApproving] = useState(false);
  const total = CATEGORIES.reduce((s, c) => s + (split[c] ?? 0), 0);
  const balance = player?.balanceCents ?? 0;
  const over = !!player && total > balance;
  const form = { playerId: player?.id, allocation: split, note: note.trim() || undefined };
  const idempotencyKey = usePostingKey(form);
  const save = useAction((pin: string) => post<TransactionDetail>("/wallet/debits", { ...form, pin, idempotencyKey }), (t) =>
    navigate("/activity", { state: { flash: `Debit posted · ${t.player.name}’s wallet balance is ${formatMoney(t.balanceAfterCents)}.`, highlight: t.id } }));
  const ready = !!player && player.status === "active" && total > 0 && !over && !Object.values(split).includes(null) && !!me.period;
  return (
    <>
      <PageHead eyebrow="WALLET MOVEMENT" title="Debit wallet" sub="Allocate a redemption across one or more categories.">
        {player && <LinkButton to={`/players/${player.id}`} icon={ArrowLeft}>Back to card</LinkButton>}
      </PageHead>
      <NoPeriod />
      <div className="cols">
        <Card title="Redemption allocation" sub="Enter the amount for each category.">
          <PlayerPicker value={player} onPick={(p) => choose(p.id)} />
          <div className="grid2">{ORDER.map((c) => (
            <Field key={c} label={CATEGORY_LABEL[c]}>{(id) => <MoneyInput id={id} big value={split[c]} onValue={(v) => setSplit((s) => ({ ...s, [c]: v }))} />}</Field>
          ))}</div>
          <NoteField value={note} onValue={setNote} />
        </Card>
        <div className="stack">
          <WalletCard player={player} />
          <Card title="Debit summary">
            <Rows>
              {ORDER.filter((c) => split[c]).map((c) => <Row key={c} label={CATEGORY_LABEL[c]}><Money cents={split[c]!} /></Row>)}
              <Row label="Total debit" strong><Money cents={total} /></Row><Row label="Balance after debit"><Money cents={balance - total} /></Row>
            </Rows>
            {over && <Notice kind="warn">That is {formatMoney(total - balance)} more than the wallet holds.</Notice>}
            <ErrorNotice error={error} />
            <Button kind="primary" className="full" icon={ArrowRight} disabled={!ready} onClick={() => setApproving(true)}>Review debit</Button>
          </Card>
        </div>
      </div>
      {approving && player && <PinDialog title="Approve debit" sub={`Enter your staff PIN to post the ${formatMoney(total)} debit for ${player.firstName} ${player.lastName}.`}
        error={save.error} busy={save.isPending} onApprove={(pin) => save.mutate(pin)} onClose={() => { setApproving(false); save.reset(); }} />}
    </>
  );
}

function PinDialog({ title, sub, error, busy, onApprove, onClose }: { title: string; sub: string; error: Error | null; busy: boolean; onApprove: (pin: string) => void; onClose: () => void }) {
  const [pin, setPin] = useState("");
  const press = (d: string) => setPin((p) => (p.length < 4 ? p + d : p));
  useEffect(() => { if (error) setPin(""); }, [error]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy]);
  return (
    <Modal title={title} sub={sub} onClose={onClose} busy={busy}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button kind="primary" icon={LockKeyhole} busy={busy} disabled={pin.length !== 4} onClick={() => onApprove(pin)}>Approve &amp; post</Button></>}>
      <div className="pin" role="status" aria-label={`${pin.length} of 4 digits entered`}>{[0, 1, 2, 3].map((i) => <i key={i} className={i < pin.length ? "on" : ""} />)}</div>
      <div className="keypad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button type="button" key={d} onClick={() => press(d)}>{d}</button>)}
        <button type="button" onClick={() => setPin("")}>Clear</button><button type="button" onClick={() => press("0")}>0</button>
        <button type="button" aria-label="Delete last digit" onClick={() => setPin((p) => p.slice(0, -1))}><Delete size={18} /></button>
      </div>
      <ErrorNotice error={error} />
    </Modal>
  );
}
