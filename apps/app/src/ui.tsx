import { type Player, formatMoney, parseMoney } from "@suncma/shared";
import { ArrowRight, Check, ChevronDown, LoaderCircle, type LucideIcon, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";
import { useDebounced, useMe, usePlayers } from "./hooks";

type ButtonProps = ComponentProps<"button"> & { kind?: "primary" | "plain" | "soft" | "warn"; icon?: LucideIcon; busy?: boolean };
export function Button({ kind = "plain", icon: Icon, busy, children, className = "", disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={`btn btn-${kind} ${className}`} disabled={disabled || busy} aria-busy={busy} {...rest}>
      {busy ? <LoaderCircle size={17} className="spin" /> : Icon && <Icon size={17} />}
      <span>{children}</span>
    </button>
  );
}

export function LinkButton({ to, kind = "plain", icon: Icon, children, state }: { to: string; kind?: "primary" | "plain" | "soft"; icon?: LucideIcon; children: ReactNode; state?: unknown }) {
  return <Link to={to} state={state} className={`btn btn-${kind}`}>{Icon && <Icon size={17} />}<span>{children}</span></Link>;
}

export function PageHead({ eyebrow, title, sub, children }: { eyebrow: string; title: string; sub: ReactNode; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · SunCMA`; }, [title]);
  return (
    <header className="page-head">
      <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="sub">{sub}</p></div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}

export const Card = ({ title, sub, action, children, className = "" }: { title?: string; sub?: string; action?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`card ${className}`}>
    {title && <div className="card-head"><h2>{title}</h2>{action}</div>}
    {sub && <p className="card-sub">{sub}</p>}
    {children}
  </section>
);

export const Notice = ({ children, kind = "good" }: { children: ReactNode; kind?: "good" | "warn" | "bad" }) => (
  <p className={`notice notice-${kind}`} role={kind === "bad" ? "alert" : "status"}>{children}</p>
);
export const ErrorNotice = ({ error }: { error: Error | null | undefined }) => (error ? <Notice kind="bad">{error.message}</Notice> : null);

/** Shows loading and failure the same way everywhere, then hands over the data. */
export function Loaded<T>({ query, children }: { query: { data?: T; error: Error | null; refetch: () => unknown }; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <div className="stack"><ErrorNotice error={query.error} /><div><Button onClick={() => query.refetch()}>Try again</Button></div></div>;
  return <p className="loading" role="status"><LoaderCircle className="spin" size={18} /> Loading</p>;
}

export const Pill = ({ tone, children }: { tone: "good" | "warn" | "idle"; children: ReactNode }) => <span className={`pill pill-${tone}`}>{children}</span>;

export const Rows = ({ children }: { children: ReactNode }) => <dl className="rows">{children}</dl>;
export const Row = ({ label, children, strong, mono, tone }: { label: string; children: ReactNode; strong?: boolean; mono?: boolean; tone?: "good" }) => (
  <div className={strong ? "row strong" : "row"}><dt>{label}</dt><dd className={`${mono ? "mono" : ""} ${tone ?? ""}`}>{children}</dd></div>
);

export function Money({ cents, sign, tint }: { cents: number; sign?: boolean; tint?: boolean }) {
  const { currency } = useMe().store;
  return <span className={tint ? (cents < 0 ? "money out" : "money in") : "money"}>{formatMoney(cents, { sign, currency })}</span>;
}

export function Modal({ title, sub, onClose, children, footer, wide, busy }: {
  title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal(); // the browser handles focus, Escape and the inert page behind
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className={wide ? "modal wide" : "modal"} aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current && !busy) onClose(); }}>
      <div className="modal-body">
        <div className="modal-head"><h2 id={id}>{title}</h2><button type="button" className="icon-btn" aria-label="Close" onClick={onClose} disabled={busy}><X size={20} /></button></div>
        {sub && <p className="modal-sub">{sub}</p>}
        {children}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </dialog>
  );
}

export function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: string }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}{hint && <small>{hint}</small>}</div>;
}

export const TextField = ({ label, hint, value, onValue, ...rest }: { label: string; hint?: string; value: string; onValue: (v: string) => void } & Omit<ComponentProps<"input">, "value">) => (
  <Field label={label} hint={hint}>{(id) => <input id={id} value={value} onChange={(e) => onValue(e.target.value)} {...rest} />}</Field>
);

export const NoteField = ({ label = "Note (optional)", value, onValue }: { label?: string; value: string; onValue: (v: string) => void }) => (
  <Field label={label}>{(id) => <textarea id={id} rows={2} maxLength={300} value={value} onChange={(e) => onValue(e.target.value)} />}</Field>
);

export function SelectField<T extends string>({ label, value, onValue, options }: { label: string; value: T; onValue: (v: T) => void; options: Record<T, string> }) {
  return (
    <Field label={label}>{(id) => (
      <span className="select"><select id={id} value={value} onChange={(e) => onValue(e.target.value as T)}>
        {(Object.entries(options) as [T, string][]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select><ChevronDown size={16} /></span>
    )}</Field>
  );
}

/** value is cents, or null while the text isn't a valid amount. */
export function MoneyInput({ id, value, onValue, big, readOnly, warn, label, autoFocus }: {
  id?: string; value: number | null; onValue: (cents: number | null) => void; big?: boolean; readOnly?: boolean; warn?: boolean; label?: string; autoFocus?: boolean;
}) {
  const { currency } = useMe().store;
  const [text, setText] = useState<string | null>(null); // only while editing
  const shown = text ?? (value === null ? "" : formatMoney(value, { currency }));
  return (
    <input id={id} aria-label={label} inputMode="decimal" autoComplete="off" readOnly={readOnly} autoFocus={autoFocus}
      className={`${big ? "big" : ""} ${value ? "filled" : ""} ${warn ? "warn" : ""}`}
      aria-invalid={text !== null && text !== "" && value === null}
      value={shown}
      onFocus={(e) => { if (readOnly) return; const el = e.currentTarget;
        // Swap to the plain number right away, so the first key typed replaces it.
        flushSync(() => setText(value ? (value / 100).toFixed(2) : "")); el.select(); }}
      onChange={(e) => { setText(e.target.value); onValue(e.target.value.trim() === "" ? 0 : parseMoney(e.target.value)); }}
      onBlur={() => { if (value !== null) setText(null); }} />
  );
}

export const initials = (first: string, last: string) => `${first.trim()[0] ?? ""}${last.trim()[0] ?? ""}`.toUpperCase();
export const Avatar = ({ first, last, photo }: { first: string; last: string; photo?: string | null }) =>
  photo ? <img className="avatar" src={photo} alt="" /> : <span className="avatar" aria-hidden>{initials(first, last)}</span>;

const PlayerLine = ({ p }: { p: Player }) => (
  <><Avatar first={p.firstName} last={p.lastName} photo={p.photo} /><span className="who"><b>{p.firstName} {p.lastName}</b><small>{p.cardNumber}</small></span></>
);

export function PlayerPicker({ label = "Player", value, onPick }: { label?: string; value: Player | null | undefined; onPick: (p: Player) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = usePlayers(useDebounced(q), "active");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const id = useId();
  return (
    <div className="field picker" ref={box} onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } }}>
      <label htmlFor={id}>{label}</label>
      <button type="button" id={id} className="picker-btn" aria-expanded={open} onClick={() => { setOpen(!open); setQ(""); }}>
        {value ? <PlayerLine p={value} /> : <span className="muted">Choose a player</span>}<ChevronDown size={16} />
      </button>
      {open && (
        <div className="picker-pop">
          <input autoFocus placeholder="Search name, phone or card number" aria-label="Search players" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul>{list.data?.map((p) => <li key={p.id}><button type="button" onClick={() => { onPick(p); setOpen(false); }}><PlayerLine p={p} /><Money cents={p.balanceCents} /></button></li>)}
            {list.data?.length === 0 && <li className="muted pad">No player matches</li>}</ul>
        </div>
      )}
    </div>
  );
}

const Lines = () => (
  <svg className="lines" viewBox="0 0 300 200" preserveAspectRatio="xMaxYMid slice" aria-hidden>
    {Array.from({ length: 17 }, (_, i) => <path key={i} d={`M${i * 11} 200C${20 + i * 11} 110 ${70 + i * 8} 60 ${150 + i * 3} 0`} />)}
    {[12, 22, 34].map((y) => <path key={y} d={`M${120 - y} ${y * 2.6}Q200 ${y - 8} 300 ${y}`} />)}
  </svg>
);
export const Hero = ({ children, className = "" }: { children: ReactNode; className?: string }) => <section className={`hero ${className}`}><Lines />{children}</section>;

export const WalletCard = ({ player }: { player: Player | null | undefined }) => (
  <Hero className="wallet">
    <div className="wallet-top"><span>Wallet balance</span>{player && <Pill tone={player.status === "active" ? "good" : "warn"}>{player.status.toUpperCase()}</Pill>}</div>
    <strong className="wallet-amount">{player ? <Money cents={player.balanceCents} /> : "–"}</strong>
    <div className="wallet-foot"><b>{player ? `${player.firstName} ${player.lastName}` : "No player chosen"}</b><span className="mono">{player?.cardNumber}</span></div>
  </Hero>
);

export const TextLink = ({ to, children }: { to: string; children: ReactNode }) => <Link to={to} className="text-link">{children} <ArrowRight size={13} /></Link>;
export const icons = { ok: Check, next: ArrowRight };
