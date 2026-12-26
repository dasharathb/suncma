import { Activity, ChartColumnBig, Download, Ellipsis, LayoutGrid, LogOut, ScanLine, Store, Ticket, TrendingUp, Upload, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import { post, session } from "./api";
import { useMe } from "./hooks";
import { Button, initials, Modal, Row, Rows } from "./ui";

// "main" items stay on the phone's bottom bar; the rest go behind More.
const NAV = [
  { to: "/", label: "Home", icon: LayoutGrid, main: true }, { to: "/players", label: "Players", icon: Users, main: true },
  { to: "/credit", label: "Credit", icon: Upload, main: true }, { to: "/debit", label: "Debit", icon: Download, main: true },
  { to: "/slips", label: "Win Slips", icon: Ticket }, { to: "/activity", label: "Activity", icon: Activity },
  { to: "/reports", label: "Reports", icon: ChartColumnBig }, { to: "/scanner", label: "Scanner", icon: ScanLine },
];

export function Layout() {
  const me = useMe();
  const [account, setAccount] = useState(false);
  const [more, setMore] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setMore(false); window.scrollTo(0, 0); }, [pathname]);
  const signOut = async () => {
    await post("/auth/logout").catch(() => {});
    session.set(null);
    location.assign("/");
  };
  return (
    <div className="shell">
      <aside className={more ? "side more-open" : "side"}>
        <div className="brand"><span className="logo"><TrendingUp size={22} /></span><b>SunCMA</b></div>
        <p className="nav-title">CASH DESK</p>
        <nav aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, main }) => (
            <NavLink key={to} to={to} end={to === "/"} className={main ? "nav-item main" : "nav-item"}><Icon size={21} /><span>{label}</span></NavLink>
          ))}
          <button type="button" className="nav-item more-btn" aria-expanded={more} onClick={() => setMore(!more)}><Ellipsis size={21} /><span>More</span></button>
        </nav>
        <footer className="side-foot">
          <p><i className={me.period ? "dot on" : "dot"} /> {me.period ? `Period ${me.period.code}` : "No open period"}</p>
          <p>{me.store.isDemo ? "Demo data · " : ""}{me.store.currency}</p>
        </footer>
      </aside>
      <header className="top">
        <span className="store"><Store size={18} /> {me.store.name}</span>
        {me.store.isDemo && <span className="demo">DEMO</span>}
        <button type="button" className="me" aria-label="Your account" onClick={() => setAccount(true)}>{initials(me.staff.firstName, me.staff.lastName)}</button>
      </header>
      <main><Outlet /></main>
      {account && (
        <Modal title={`${me.staff.firstName} ${me.staff.lastName}`} onClose={() => setAccount(false)}
          footer={<Button kind="primary" icon={LogOut} onClick={signOut}>Sign out</Button>}>
          <Rows><Row label="Role">{me.staff.role === "manager" ? "Manager" : "Cashier"}</Row><Row label="Store">{me.store.name}</Row></Rows>
        </Modal>
      )}
    </div>
  );
}
