import { type DetectedReceipt, LOW_CONFIDENCE, type ReportType, type ScanDraft, type ScanPart, type ScanSummary, formatMoney, instantToZoned, zonedToInstant } from "@suncma/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowRight, ArrowUpRight, Camera, Check, CircleCheck, Layers, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { get, post, put } from "../api";
import { LiveCamera, PhotoButton, type Viewfinder } from "../Camera";
import { useAction, useFormat, useMe } from "../hooks";
import { Button, Card, ErrorNotice, LinkButton, Money, MoneyInput, Notice, PageHead, Pill, Row, Rows, SelectField, TextField } from "../ui";

const KINDS: Record<ReportType, string> = { bookkeeping: "Bookkeeping", dailies: "Dailies" };
type Column = "cashIn" | "match" | "remoteIn" | "totalOut" | "remoteOut";
const COLUMNS: [Column, string, boolean][] = [
  ["cashIn", "Credits in (money in)", true], ["match", "Match", false], ["remoteIn", "Remote in", false],
  ["totalOut", "Total paid (money out)", true], ["remoteOut", "Remote out", false],
];
interface Line { key: number; number: string; values: Record<Column, number | null>; unsure: Set<Column> }
interface Review { id: number; kind: ReportType; reportedAt: string; lines: Line[] }

let nextKey = 0;
const toLines = (d: DetectedReceipt): Line[] => d.readings.map((r) => ({
  key: nextKey++, number: String(r.number),
  values: { cashIn: r.cashIn.cents, match: r.match.cents, remoteIn: r.remoteIn.cents, totalOut: r.totalOut.cents, remoteOut: r.remoteOut.cents },
  unsure: new Set(COLUMNS.map(([c]) => c).filter((c) => r[c].confidence < LOW_CONFIDENCE)),
}));
const sum = (lines: Line[], cols: Column[]) => lines.reduce((s, l) => s + cols.reduce((t, c) => t + (l.values[c] ?? 0), 0), 0);
const MONEY_IN: Column[] = ["cashIn", "match", "remoteIn"];

/** Takes in what another photo added. Anything already typed, renumbered or removed by hand stays that way. */
function mergeLines(lines: Line[], before: DetectedReceipt, after: DetectedReceipt): Line[] {
  const old = new Map(toLines(before).map((l) => [l.number, l]));
  const fresh = new Map(toLines(after).map((l) => [l.number, l]));
  const kept = lines.map((l) => {
    const was = old.get(l.number), now = fresh.get(l.number);
    if (!now) return l;
    const values = { ...l.values }, unsure = new Set(l.unsure);
    for (const [c] of COLUMNS) {
      const untouched = was && l.values[c] === was.values[c] && l.unsure.has(c) === was.unsure.has(c);
      if (!untouched && l.values[c] !== null) continue;
      values[c] = now.values[c];
      if (now.unsure.has(c)) unsure.add(c); else unsure.delete(c);
    }
    return { ...l, values, unsure };
  });
  const added = [...fresh.values()].filter((l) => !old.has(l.number) && !lines.some((x) => x.number === l.number));
  return [...kept, ...added].sort((a, b) => Number(a.number) - Number(b.number));
}

/** "part" when the figures show something is missing, "unknown" when no printed total was found to compare with. */
function coverage(d: DetectedReceipt, lines: Line[]): "whole" | "part" | "unknown" {
  if (!lines.length || lines.some((l) => Object.values(l.values).some((v) => v === null))) return "part";
  if (d.printedTotalCents === null) return "unknown";
  return d.printedTotalCents > sum(lines, ["totalOut"]) ? "part" : "whole";
}

export function ScannerPage() {
  const f = useFormat();
  const me = useMe();
  const [draft, setDraft] = useState<ScanDraft | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [saved, setSaved] = useState<Review | null>(null);
  const [photos, setPhotos] = useState<string[]>([]); // top to bottom
  const [pending, setPending] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const urls = useRef<string[]>([]);
  const forget = useCallback(() => { urls.current.forEach((u) => URL.revokeObjectURL(u)); urls.current = []; }, []);
  useEffect(() => forget, [forget]);
  const preview = (p: Blob) => {
    const url = URL.createObjectURL(p);
    urls.current.push(url);
    setPending(url);
    return url;
  };

  const add = useAction(async (p: Blob) => { const url = preview(p); return { url, part: await post<ScanPart>(`/scans/${draft!.id}/parts`, p) }; }, ({ url, part }) => {
    const before = draft!.detected, after = part.detected;
    setPhotos(part.above ? [url, ...photos] : [...photos, url]);
    setReview((r) => r && {
      ...r, lines: mergeLines(r.lines, before, after), kind: r.kind === before.kind ? after.kind : r.kind,
      reportedAt: !before.printedAt && after.printedAt && step === "detected" ? reportTime(after.printedAt) : r.reportedAt,
    });
    setDraft({ ...draft!, detected: after });
    setAdding(false);
  });
  const read = useAction(async (p: Blob) => { const url = preview(p); return { url, d: await post<ScanDraft>("/scans", p) }; }, ({ url, d }) => {
    setPhotos([url]);
    setDraft(d);
    setReview({ id: d.id, kind: d.detected.kind, reportedAt: reportTime(d.detected.printedAt), lines: toLines(d.detected) });
  });
  // The clock on a master unit is often wrong, so its time is only used when it falls inside the open period.
  const reportTime = (printed: string | null): string => {
    const now = instantToZoned(new Date(), f.timeZone);
    const m = printed?.match(/^(\d+)-(\d+)-(\d{4}) (\d+):(\d+)$/);
    if (!m || !me.period) return now;
    const p2 = (s?: string) => s!.padStart(2, "0");
    const local = `${m[3]}-${p2(m[1])}-${p2(m[2])}T${p2(m[4])}:${m[5]}`;
    return local >= instantToZoned(me.period.openedAt, f.timeZone) && local <= now ? local : now;
  };
  const [step, setStep] = useState<"detected" | "review">("detected");
  const restart = () => { setDraft(null); setReview(null); setSaved(null); setPhotos([]); setPending(null); setAdding(false); setStep("detected"); read.reset(); add.reset(); forget(); };
  const addMore = () => { add.reset(); setAdding(true); };

  if (!me.period) return <><PageHead eyebrow="RECEIPT SCANNER" title="Scan receipt" sub="Capture a receipt from the master unit." /><Notice kind="warn">No period is open. Open the next period from Home before scanning its report.</Notice></>;
  if (saved) return <Saved r={saved} onNext={restart} />;
  if (!draft || !review) return <Capture key="first" busy={read.isPending} error={read.error} photo={pending} onPhoto={(p) => read.mutate(p)} />;
  if (adding) return <Capture key="more" after={draft.detected.readings.at(-1)?.number ?? 0} busy={add.isPending} error={add.error} photo={pending} onPhoto={(p) => add.mutate(p)} onBack={() => setAdding(false)} />;
  if (step === "detected") return <Detected d={draft.detected} r={review} photos={photos} onRetake={restart} onAdd={addMore} onContinue={() => setStep("review")} />;
  return <ReviewStep d={draft} r={review} setR={setReview} photos={photos} onRetake={restart} onAdd={addMore} onSaved={() => setSaved(review)} />;
}

const Photos = ({ all }: { all: string[] }) => (
  <div className="scan-photo">{all.map((src, i) => <img key={src} src={src} alt={all.length > 1 ? `The scanned receipt, part ${i + 1} of ${all.length}` : "The scanned receipt"} />)}</div>
);

/** With `after` and `onBack` it takes the next part of a receipt whose last machine so far was `after`. */
function Capture({ busy, error, photo, after, onPhoto, onBack }: {
  busy: boolean; error: Error | null; photo: string | null; after?: number; onPhoto: (p: Blob) => void; onBack?: () => void;
}) {
  const navigate = useNavigate();
  const finder = useRef<Viewfinder>(null);
  const [ready, setReady] = useState(false);
  const onReady = useCallback((r: boolean) => setReady(r), []);
  return (
    <div className={onBack ? "capture more" : "capture"}>
      {busy
        ? <div className="finder"><img src={photo ?? ""} alt="The photo being read" /><div className="reading" role="status"><LoaderCircle size={18} className="spin" />Reading the receipt. This takes a few seconds.</div></div>
        : <LiveCamera ref={finder} onReady={onReady} />}
      <div className="capture-side">
        {onBack
          ? <PageHead eyebrow="RECEIPT SCANNER" title="Add remaining receipt" sub={after ? `Start from machine ${after}, the last one read. Overlap is fine.` : "Capture the part that is missing."}><Button icon={X} disabled={busy} onClick={onBack}>Back</Button></PageHead>
          : <PageHead eyebrow="RECEIPT SCANNER" title="Scan receipt" sub="Capture a receipt from the master unit."><Button icon={X} className="overlay-only" onClick={() => navigate("/")}>Close</Button></PageHead>}
        <Card title="Image tips"><ul className="tips">{["Use a clear, well-lit receipt", "Long receipt? Capture it in parts", "Avoid shadows and blur", "Use a flat surface"].map((t) => <li key={t}><Check size={16} />{t}</li>)}</ul></Card>
        <div className="capture-actions">
          <ErrorNotice error={error} />
          <Button kind="primary" className="full tall" icon={Camera} disabled={!ready} busy={busy} onClick={async () => { const p = await finder.current?.capture(); if (p) onPhoto(p); }}>Capture receipt</Button>
          {!busy && <PhotoButton camera={false} maxSide={4000} onPhoto={onPhoto}>Upload image</PhotoButton>}
        </div>
      </div>
    </div>
  );
}

const Totals = ({ lines }: { lines: Line[] }) => (
  <div className="in-out">
    <div className="tile in"><ArrowUpRight size={20} /><small>Money in</small><strong><Money cents={sum(lines, MONEY_IN)} /></strong></div>
    <div className="tile out"><ArrowDown size={20} /><small>Money out</small><strong><Money cents={sum(lines, ["totalOut"])} /></strong></div>
  </div>
);

function Detected({ d, r, photos, onRetake, onAdd, onContinue }: { d: DetectedReceipt; r: Review; photos: string[]; onRetake: () => void; onAdd: () => void; onContinue: () => void }) {
  const covers = coverage(d, r.lines);
  const out = sum(r.lines, ["totalOut"]);
  return (
    <>
      <PageHead eyebrow="RECEIPT SCANNER" title={r.lines.length ? "Receipt detected" : "No machine totals yet"} sub={r.lines.length ? "The receipt was read and the report identified." : "Add the part of the receipt that lists the machines, or retake."}><Button onClick={onRetake}>Retake</Button><Button kind={covers === "whole" ? "plain" : "primary"} icon={Plus} onClick={onAdd}>Add remaining receipt</Button></PageHead>
      <div className="cols scan">
        <Photos all={photos} />
        <Card title={KINDS[d.kind]} action={<Pill tone={d.confidence >= LOW_CONFIDENCE ? "good" : "warn"}>{d.confidence}% sure of the title</Pill>}>
          <Rows>
            <Row label="Saves to">{KINDS[d.kind]}</Row><Row label="Machines">{d.readings.length}</Row>
            <Row label="Printed on the receipt">{d.printedAt ?? "Not readable"}</Row>{d.serial && <Row label="Serial" mono>{d.serial}</Row>}
          </Rows>
          <Totals lines={r.lines} />
          {covers === "part" && <Notice kind="warn">{!r.lines.length
            ? "No machine could be read in this photo. If it is only the top of the receipt, add the remaining part. If it is blurred or far away, retake it closer."
            : d.printedTotalCents !== null && d.printedTotalCents > out
            ? `The receipt prints ${formatMoney(d.printedTotalCents)} as the total paid, and ${formatMoney(d.printedTotalCents - out)} of it is not in the photo yet. If the receipt continues, add the remaining part.`
            : "Some amounts could not be read. If the receipt continues, add the remaining part."}</Notice>}
          {covers === "unknown" && <Notice kind="warn">The printed total was not found, so check that every machine is here. If part of the receipt is missing, add it.</Notice>}

          <Button kind={covers === "whole" ? "primary" : "plain"} className="full" icon={ArrowRight} onClick={onContinue}>Continue to review</Button>
        </Card>
      </div>
    </>
  );
}

function ReviewStep({ d, r, setR, photos, onRetake, onAdd, onSaved }: { d: ScanDraft; r: Review; setR: (r: Review) => void; photos: string[]; onRetake: () => void; onAdd: () => void; onSaved: () => void }) {
  const f = useFormat();
  const edit = (key: number, change: (l: Line) => Line) => setR({ ...r, lines: r.lines.map((l) => (l.key === key ? change(l) : l)) });
  // Extra columns only appear when the receipt has them.
  const columns = COLUMNS.filter(([c, , always]) => always || r.lines.some((l) => l.values[c]));
  const blank = r.lines.some((l) => Object.values(l.values).some((v) => v === null));
  const unsure = r.lines.reduce((n, l) => n + l.unsure.size, 0);
  const out = sum(r.lines, ["totalOut"]);
  const printed = d.detected.printedTotalCents;
  const numbers = r.lines.map((l) => Number(l.number));
  const valid = r.lines.length > 0 && numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= 999) && new Set(numbers).size === numbers.length &&
    r.lines.every((l) => Object.values(l.values).every((v) => v !== null)) && !!r.reportedAt;
  const isNew = (n: number) => n > 0 && !d.knownMachines.includes(n);
  const save = useAction(() => put(`/scans/${r.id}`, {
    kind: r.kind, reportedAt: zonedToInstant(r.reportedAt.slice(0, 10), r.reportedAt.slice(11, 16), f.timeZone).toISOString(),
    readings: r.lines.map((l) => ({ number: Number(l.number), cashInCents: l.values.cashIn, matchCents: l.values.match, remoteInCents: l.values.remoteIn, totalOutCents: l.values.totalOut, remoteOutCents: l.values.remoteOut })),
  }), onSaved);
  return (
    <>
      <PageHead eyebrow="RECEIPT SCANNER" title="Review extracted data" sub="Check and confirm the details before saving."><Button onClick={onRetake}>Retake</Button><Button icon={Plus} onClick={onAdd}>Add remaining receipt</Button></PageHead>
      <div className="cols scan">
        <Photos all={photos} />
        <Card>
          <div className="grid2">
            <SelectField label="Report type" value={r.kind} onValue={(kind) => setR({ ...r, kind })} options={KINDS} />
            <TextField label="Report time" type="datetime-local" value={r.reportedAt} onValue={(reportedAt) => setR({ ...r, reportedAt })} hint={d.detected.printedAt ? `The receipt says ${d.detected.printedAt}` : undefined} />
          </div>
          <div className="table-wrap"><table className="edit">
            <thead><tr><th>#</th>{columns.map(([c, label]) => <th key={c}>{label}</th>)}<th /></tr></thead>
            <tbody>{r.lines.map((l) => (
              <tr key={l.key}>
                <td><input aria-label="Machine number" inputMode="numeric" value={l.number} onChange={(e) => edit(l.key, (x) => ({ ...x, number: e.target.value.replace(/\D/g, "").slice(0, 3) }))} />{isNew(Number(l.number)) && <small className="new">New</small>}</td>
                {columns.map(([c, label]) => (
                  <td key={c}><MoneyInput label={`${label}, machine ${l.number}`} value={l.values[c]} warn={l.unsure.has(c)}
                    onValue={(v) => edit(l.key, (x) => { const u = new Set(x.unsure); u.delete(c); return { ...x, values: { ...x.values, [c]: v }, unsure: u }; })} /></td>
                ))}
                <td><button type="button" className="icon-btn" aria-label={`Remove machine ${l.number}`} onClick={() => setR({ ...r, lines: r.lines.filter((x) => x.key !== l.key) })}><Trash2 size={16} /></button></td>
              </tr>
            ))}</tbody>
            <tfoot><tr><td>Totals</td>{columns.map(([c]) => <td key={c}><Money cents={sum(r.lines, [c])} />{c === "totalOut" && printed !== null && printed === out && <Check size={15} />}</td>)}<td /></tr></tfoot>
          </table></div>
          <div><Button icon={Plus} onClick={() => setR({ ...r, lines: [...r.lines, { key: nextKey++, number: String(Math.max(0, ...numbers) + 1), values: { cashIn: 0, match: 0, remoteIn: 0, totalOut: 0, remoteOut: 0 }, unsure: new Set() }] })}>Add machine</Button></div>
          {printed !== null && printed !== out && <Notice kind="warn">The receipt prints {formatMoney(printed)} as the total paid, but these rows add up to {formatMoney(out)}. Check for a misread or missing machine.</Notice>}
          {blank && <Notice kind="warn">Blank amounts could not be read. Type them from the receipt, or retake the photo closer up, before saving.</Notice>}
          {unsure > 0 && <Notice kind="warn">{unsure} {unsure === 1 ? "value needs" : "values need"} review (hard to read). Correct anything that differs from the receipt.</Notice>}
          {numbers.some(isNew) && <Notice kind="warn">Rows marked New are machines this store doesn't have yet. Saving adds them.</Notice>}
          <ErrorNotice error={save.error} />
          <Button kind="primary" className="full" icon={Check} disabled={!valid} busy={save.isPending} onClick={() => save.mutate(undefined)}>Confirm &amp; save</Button>
        </Card>
      </div>
    </>
  );
}

function Saved({ r, onNext }: { r: Review; onNext: () => void }) {
  const f = useFormat();
  const recent = useQuery({ queryKey: ["scans"], queryFn: () => get<ScanSummary[]>("/scans") });
  return (
    <>
      <div className="saved"><CircleCheck size={56} /><h1>Saved to {KINDS[r.kind]}</h1></div>
      <div className="cols">
        <Card title="Report summary">
          <Rows><Row label="Machines">{r.lines.length}</Row><Row label="Report time">{r.reportedAt.replace("T", " · ")}</Row></Rows>
          <Totals lines={r.lines} />
        </Card>
        <Card title="Machine summary"><div className="table-wrap"><table className="compact">
          <thead><tr><th>#</th><th className="end">Credits in</th><th className="end">Total paid</th></tr></thead>
          <tbody>{r.lines.map((l) => <tr key={l.key}><td>{l.number.padStart(2, "0")}</td><td className="end"><Money cents={sum([l], MONEY_IN)} /></td><td className="end"><Money cents={l.values.totalOut ?? 0} /></td></tr>)}</tbody>
        </table></div></Card>
      </div>
      <div className="grid2"><Button kind="primary" className="tall" icon={Camera} onClick={onNext}>Scan next receipt</Button><LinkButton to="/reports" icon={Layers}>Open bookkeeping</LinkButton></div>
      <Card title="Recent scans"><div className="table-wrap"><table className="compact"><tbody>{recent.data?.map((s) => (
        <tr key={s.id}><td><b>{KINDS[s.kind]}</b></td><td className="mono">{s.reference}</td><td>{f.dateTime(s.reportedAt)}</td><td>{s.machines} machines</td><td><Money cents={s.totalInCents} /> in</td><td><Money cents={s.totalOutCents} /> out</td></tr>
      ))}</tbody></table></div></Card>
    </>
  );
}
