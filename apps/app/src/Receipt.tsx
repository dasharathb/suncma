import { CATEGORIES, CATEGORY_LABEL, formatMoney, type TransactionDetail } from "@suncma/shared";
import { Check, Printer, Share2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { isNative, post } from "./api";
import { useAction, useFormat, useMe, usePostingKey, useTransaction } from "./hooks";
import { printOrShare } from "./output";
import { Button, ErrorNotice, Loaded, Modal, Money, Row, Rows, TextField } from "./ui";

/** The receipt dialog, and the reversal that starts from it. */
export function Receipt({ id, onClose }: { id: number; onClose: () => void }) {
  const [reversing, setReversing] = useState(false);
  const query = useTransaction(id);
  if (reversing && query.data) return <Reverse t={query.data} onClose={() => setReversing(false)} onDone={onClose} />;
  return <Paper query={query} onClose={onClose} onReverse={() => setReversing(true)} />;
}

function Paper({ query, onClose, onReverse }: { query: ReturnType<typeof useTransaction>; onClose: () => void; onReverse: () => void }) {
  const f = useFormat();
  const me = useMe();
  const t = query.data;
  const money = (c: number) => formatMoney(c, { currency: me.store.currency });
  const totalLabel = !t ? "" : t.kind === "debit" ? "Total debit" : t.kind === "credit" ? "Total credit" : "Amount returned";
  const total = !t ? 0 : t.kind === "reversal" ? t.amountCents : Math.abs(t.amountCents);
  const lines: [string, string, string?][] = t ? [
    ["Player", t.player.name], ["Card", t.player.cardNumber, "mono"], ["Type", t.type],
    ...(t.slip ? [["Slip", t.slip, "mono"] as [string, string, string]] : []),
    ...CATEGORIES.filter((c) => t.allocation[c]).map((c): [string, string] => [CATEGORY_LABEL[c], money(t.allocation[c]!)]),
    [t.kind === "reversal" && t.amountCents < 0 ? "Amount taken back" : totalLabel, money(total), "strong"],
    ["Wallet balance", money(t.balanceAfterCents)], ["Served by", t.staff], ...(t.note ? [["Note", t.note] as [string, string]] : []),
  ] : [];
  return (
    <Modal title="Transaction receipt" onClose={onClose} footer={t && (
      <>
        {t.reversible && me.staff.role === "manager" && me.period && <Button kind="warn" onClick={onReverse}>Reverse transaction</Button>}
        <Button kind="primary" icon={isNative ? Share2 : Printer} onClick={() => printOrShare(`${me.store.receiptName} ${t.receipt}`, lines.map(([a, b]) => [a, b]))}>{isNative ? "Share receipt" : "Print receipt"}</Button>
      </>
    )}>
      <Loaded query={query}>{(t) => (
        <div className="paper">
          <div className="paper-head"><h3>{me.store.receiptName}</h3><span className="mono">{t.receipt}</span></div>
          <p>{f.date(t.time)} · {f.time(t.time)} · Period {t.period}{t.status === "reversed" && " · REVERSED"}</p>
          <dl>{lines.map(([a, b, c]) => <div key={a} className={c === "strong" ? "strong" : ""}><dt>{a}</dt><dd className={c === "mono" ? "mono" : ""}>{b}</dd></div>)}</dl>
        </div>
      )}</Loaded>
    </Modal>
  );
}

function Reverse({ t, onClose, onDone }: { t: TransactionDetail; onClose: () => void; onDone: () => void }) {
  const navigate = useNavigate();
  const [reason, setReason] = useState("");
  const idempotencyKey = usePostingKey({ id: t.id, reason });
  const save = useAction(() => post<TransactionDetail>(`/transactions/${t.id}/reverse`, { reason, idempotencyKey }), (r) => {
    onDone(); // already on Activity, navigating alone would leave the dialog open
    navigate("/activity", { state: { flash: `Reversal posted · ${r.player.name}’s wallet balance is ${formatMoney(r.balanceAfterCents)}.`, highlight: r.id } });
  });
  const after = t.currentBalanceCents - t.amountCents;
  return (
    <Modal title="Reverse transaction" sub={`Create a reversing entry for receipt ${t.receipt}. The original ${t.kind} stays visible in Activity.`} onClose={onClose} busy={save.isPending}
      footer={<><Button onClick={onClose} disabled={save.isPending}>Cancel</Button><Button kind="warn" icon={Check} busy={save.isPending} disabled={reason.trim().length < 3} onClick={() => save.mutate(undefined)}>Confirm reversal</Button></>}>
      <Rows>
        <Row label={`Original ${t.kind}`}><Money cents={t.amountCents} sign /></Row>
        <Row label="Wallet change on reversal"><Money cents={-t.amountCents} sign tint /></Row>
        <Row label="Balance after reversal" strong><Money cents={after} /></Row>
      </Rows>
      <TextField label="Reason" value={reason} onValue={setReason} maxLength={300} autoFocus />
      <ErrorNotice error={save.error} />
    </Modal>
  );
}
