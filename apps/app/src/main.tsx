import "@fontsource-variable/noto-sans";
import type { Me } from "@suncma/shared";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import { useRegisterSW } from "virtual:pwa-register/react";
import { ApiError, get, isNative, session, setSignedOutHandler } from "./api";
import { MeContext } from "./hooks";
import { Layout } from "./Layout";
import { ActivityPage } from "./pages/ActivityPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PlayerPage, PlayersPage, RegisterPage } from "./pages/PlayerPages";
import { ReportsPage } from "./pages/ReportsPage";
import { ScannerPage } from "./pages/ScannerPage";
import { SlipsPage } from "./pages/SlipsPage";
import { CreditPage, DebitPage } from "./pages/WalletPages";
import "./styles.css";
import { Button, Loaded, Notice } from "./ui";

const client = new QueryClient({
  defaultOptions: {
    queries: {
      // Several tablets can work the same desk, so what's on screen is refreshed regularly.
      refetchInterval: 20_000, staleTime: 2_000,
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
    },
  },
});

function UpdatePrompt() {
  const { needRefresh: [ready], updateServiceWorker } = useRegisterSW();
  return ready ? <div className="toast"><span>A new version is ready.</span><Button kind="primary" onClick={() => updateServiceWorker(true)}>Update</Button></div> : null;
}

function App() {
  const [signedIn, setSignedIn] = useState(() => !!session.get());
  const queryClient = useQueryClient();
  useEffect(() => setSignedOutHandler(() => { setSignedIn(false); queryClient.clear(); }), [queryClient]);
  const me = useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me"), enabled: signedIn });
  if (!signedIn) return <LoginPage onDone={() => setSignedIn(true)} />;
  if (!me.data) return <main className="boot"><Loaded query={me}>{() => null}</Loaded></main>;
  return (
    <MeContext value={me.data}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="players" element={<PlayersPage />} />
          <Route path="players/new" element={<RegisterPage />} />
          <Route path="players/:id" element={<PlayerPage />} />
          <Route path="credit" element={<CreditPage />} />
          <Route path="debit" element={<DebitPage />} />
          <Route path="slips" element={<SlipsPage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="scanner" element={<ScannerPage />} />
          <Route path="*" element={<Notice kind="warn">That page doesn't exist.</Notice>} />
        </Route>
      </Routes>
    </MeContext>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter><App /></BrowserRouter>
      {!isNative && <UpdatePrompt />}
    </QueryClientProvider>
  </StrictMode>,
);
