import { type Player, type PlayerDetail, formatPhone } from "@suncma/shared";
import { ArrowLeft, ArrowRight, Download, Plus, Search, Upload } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { patch, post } from "../api";
import { PhotoButton } from "../Camera";
import { useAction, useDebounced, useFormat, useMe, usePlayer, usePlayers } from "../hooks";
import { toDataUrl } from "../image";
import { Receipt } from "../Receipt";
import { Avatar, Button, Card, ErrorNotice, LinkButton, Loaded, Money, Notice, PageHead, Pill, Row, Rows, SelectField, TextField, WalletCard } from "../ui";
import { TransactionTable } from "./ActivityPage";

export function PlayersPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | Player["status"]>("");
  const players = usePlayers(useDebounced(q), status);
  const navigate = useNavigate();
  return (
    <>
      <PageHead eyebrow="PLAYER WALLETS" title="Players" sub="Search for a player to open their digital card.">
        <LinkButton to="/players/new" kind="primary" icon={Plus}>Register player</LinkButton>
      </PageHead>
      <div className="filters">
        <label className="search"><Search size={16} /><input placeholder="Search name, phone or card number" aria-label="Search name, phone or card number" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <SelectField label="Status" value={status} onValue={setStatus} options={{ "": "All players", active: "Active", blocked: "Blocked" }} />
      </div>
      <Loaded query={players}>{(list) => (list.length ? (
        <div className="card flush"><div className="table-wrap"><table>
          <thead><tr><th>Player</th><th className="wide-only">Card number</th><th className="wide-only">Phone</th><th>Balance</th><th className="wide-only">Status</th><th /></tr></thead>
          <tbody>{list.map((p) => (
            <tr key={p.id} className="click" onClick={() => navigate(`/players/${p.id}`)}>
              <td><span className="player-cell"><Avatar first={p.firstName} last={p.lastName} photo={p.photo} /><span className="who"><b>{p.firstName} {p.lastName}</b><small>{p.email}</small></span></span></td>
              <td className="mono wide-only">{p.cardNumber}</td><td className="wide-only">{formatPhone(p.phone)}</td><td><Money cents={p.balanceCents} /></td>
              <td className="wide-only"><Pill tone={p.status === "active" ? "good" : "warn"}>{p.status === "active" ? "Active" : "Blocked"}</Pill></td>
              <td className="end"><button type="button" className="text-link" aria-label={`Open card for ${p.firstName} ${p.lastName}`}>Open card <ArrowRight size={14} /></button></td>
            </tr>
          ))}</tbody>
        </table></div></div>
      ) : <Notice>{q ? "No player matches that search." : "No players yet."}</Notice>)}</Loaded>
    </>
  );
}

export function RegisterPage() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ phone: "", firstName: "", lastName: "", email: "", password: "" });
  const [photo, setPhoto] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = useAction(() => post<PlayerDetail>("/players", { ...form, photo }), (p) => navigate(`/players/${p.id}`, { replace: true }));
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(undefined); };
  return (
    <>
      <PageHead eyebrow="PLAYERS / REGISTRATION" title="Register player" sub="Enter their details to create a player profile and digital card.">
        <LinkButton to="/players" icon={ArrowLeft}>Back to Players</LinkButton>
      </PageHead>
      <div className="cols">
        <Card title="Player details">
          <form className="stack" onSubmit={submit} noValidate>
            <TextField label="Phone number" value={form.phone} onValue={set("phone")} type="tel" autoComplete="off" autoFocus placeholder="(202) 555-0100" />
            <div className="grid2">
              <TextField label="First name" value={form.firstName} onValue={set("firstName")} autoComplete="off" />
              <TextField label="Last name" value={form.lastName} onValue={set("lastName")} autoComplete="off" />
            </div>
            <TextField label="Email (optional)" value={form.email} onValue={set("email")} type="email" autoComplete="off" />
            <TextField label="Password (optional)" value={form.password} onValue={set("password")} type="password" autoComplete="new-password" placeholder="Set a password" />
            <ErrorNotice error={save.error} />
            <div className="actions left">
              <Button onClick={() => navigate("/players")}>Cancel</Button>
              <Button type="submit" kind="primary" icon={Plus} busy={save.isPending} disabled={!form.phone.trim() || !form.firstName.trim() || !form.lastName.trim()}>Create player</Button>
            </div>
          </form>
        </Card>
        <div className="stack">
          <Card title="Player photo">
            <div className="photo-row"><Avatar first={form.firstName || "?"} last={form.lastName} photo={photo} /><span>{photo ? "This photo appears on the card." : "Initials appear on the card until a photo is added."}</span></div>
            <div><PhotoButton kind="plain" icon={Plus} square maxSide={256} onPhoto={async (b) => setPhoto(await toDataUrl(b))}>{photo ? "Change photo" : "Add photo"}</PhotoButton></div>
          </Card>
          <Card title="New digital card"><Rows><Row label="Card number">Assigned on creation</Row><Row label="Opening balance"><Money cents={0} /></Row></Rows></Card>
        </div>
      </div>
    </>
  );
}

export function PlayerPage() {
  const player = usePlayer(Number(useParams().id));
  return <Loaded query={player}>{(p) => <Profile p={p} />}</Loaded>;
}

function Profile({ p }: { p: PlayerDetail }) {
  const f = useFormat();
  const me = useMe();
  const [receipt, setReceipt] = useState<number | null>(null);
  const active = p.status === "active";
  const toggle = useAction(() => patch(`/players/${p.id}`, { status: active ? "blocked" : "active" }));
  return (
    <>
      <PageHead eyebrow="PLAYERS / DIGITAL CARD" title={`${p.firstName} ${p.lastName}`} sub={`Member since ${f.longDate(p.createdAt)}`}>
        <LinkButton to="/players" icon={ArrowLeft}>Back to Players</LinkButton>
        {active && <LinkButton to={`/credit?player=${p.id}`} kind="soft" icon={Upload}>Credit wallet</LinkButton>}
        {active && <LinkButton to={`/debit?player=${p.id}`} kind="primary" icon={Download}>Debit wallet</LinkButton>}
      </PageHead>
      <div className="cols">
        <div className="stack">
          <Card title="Recent activity">{p.recent.length ? <TransactionTable list={p.recent} onOpen={setReceipt} showPlayer={false} /> : <Notice>No wallet activity yet.</Notice>}</Card>
          <Card title="Contact details"><Rows><Row label="Phone">{formatPhone(p.phone)}</Row><Row label="Email">{p.email ?? "None"}</Row></Rows></Card>
        </div>
        <div className="stack">
          <WalletCard player={p} />
          <Card title="Card details">
            <Rows><Row label="Card number" mono>{p.cardNumber}</Row><Row label="Card status"><Pill tone={active ? "good" : "warn"}>{active ? "Active" : "Blocked"}</Pill></Row></Rows>
            {me.staff.role === "manager" && <div><Button busy={toggle.isPending} onClick={() => toggle.mutate(undefined)}>{active ? "Block card" : "Unblock card"}</Button></div>}
            <ErrorNotice error={toggle.error} />
          </Card>
        </div>
      </div>
      {receipt && <Receipt id={receipt} onClose={() => setReceipt(null)} />}
    </>
  );
}
