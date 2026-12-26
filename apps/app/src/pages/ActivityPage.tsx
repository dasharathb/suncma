import type { Transaction, WinSlip } from "@suncma/shared";
import { CalendarDays } from "lucide-react";
import { useRef, useState } from "react";
import { useLocation } from "react-router";
import { useActivity, useFormat } from "../hooks";
import { Receipt } from "../Receipt";
import { Button, Card, Loaded, Money, Notice, PageHead, Pill, TextLink } from "../ui";
import { SlipDialog, SlipTable } from "./SlipsPage";

export function TransactionTable({ list, onOpen, showPlayer = true, highlight }: { list: Transaction[]; onOpen: (id: number) => void; showPlayer?: boolean; highlight?: number }) {
  const f = useFormat();
  return (
    <div className="table-wrap"><table className={showPlayer ? "" : "compact"}>
      <thead><tr><th>Time</th>{showPlayer && <th>Player</th>}<th>Type</th><th>Amount</th><th className="wide-only">{showPlayer ? "Balance after" : "Balance"}</th>{showPlayer && <th className="wide-only">Status</th>}<th className="end">{showPlayer && "Receipt"}</th></tr></thead>
      <tbody>{list.map((t) => (
        <tr key={t.id} className={`${t.id === highlight ? "hl" : ""} ${t.status === "reversed" ? "was-reversed" : ""}`}>
          <td title={f.date(t.time)}>{f.date(t.time) === f.date(new Date().toISOString()) ? "" : `${f.date(t.time).slice(0, 6)}, `}{f.time(t.time)}</td>{showPlayer && <td>{t.player.name}</td>}<td>{t.type}</td>
          <td><Money cents={t.amountCents} sign tint /></td><td className="wide-only"><Money cents={t.balanceAfterCents} /></td>
          {showPlayer && <td className="wide-only"><Pill tone={t.status === "completed" ? "good" : "warn"}>{t.status === "completed" ? "Completed" : "Reversed"}</Pill></td>}
          <td className="end"><button type="button" className="text-link" aria-label={`Receipt ${t.receipt}`} onClick={() => onOpen(t.id)}>Receipt</button></td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

export function ActivityPage() {
  const f = useFormat();
  const [date, setDate] = useState("");
  const activity = useActivity(date);
  const [receipt, setReceipt] = useState<number | null>(null);
  const [slip, setSlip] = useState<WinSlip | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { state } = useLocation() as { state: { flash?: string; highlight?: number } | null };
  const period = activity.data?.period;
  return (
    <>
      <PageHead eyebrow={date ? "ONE DAY" : `PERIOD ${period?.code ?? ""}`} title="Activity"
        sub={date ? "Wallet transactions and win slips for the chosen day." : `Review posted wallet transactions and win slips for the ${period?.closedAt ? "last" : "open"} period.`}>
        {date && <Button onClick={() => setDate("")}>Show the period</Button>}
        <span className="date-btn">
          <Button icon={CalendarDays} onClick={() => { try { picker.current!.showPicker(); } catch { picker.current!.focus(); } }}>{date ? f.date(`${date}T12:00:00Z`) : period ? f.date(period.openedAt) : "Choose a day"}</Button>
          <input ref={picker} type="date" aria-label="Choose a day" value={date} onChange={(e) => setDate(e.target.value)} tabIndex={-1} />
        </span>
      </PageHead>
      {state?.flash && <Notice>{state.flash}</Notice>}
      <Loaded query={activity}>{(a) => (
        <>
          <Card title="Wallet transactions" sub="Latest first">
            {a.transactions.length ? <TransactionTable list={a.transactions} onOpen={setReceipt} highlight={state?.highlight} /> : <Notice>No wallet transactions yet.</Notice>}
          </Card>
          <Card title="Win slips" action={<TextLink to="/slips">Open Win Slips</TextLink>}>
            {a.slips.length ? <SlipTable list={a.slips} onOpen={setSlip} /> : <Notice>No credited slips yet.</Notice>}
          </Card>
        </>
      )}</Loaded>
      {receipt && <Receipt key={receipt} id={receipt} onClose={() => setReceipt(null)} />}
      {slip && <SlipDialog slip={slip} onClose={() => setSlip(null)} />}
    </>
  );
}
