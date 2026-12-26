import { LogIn, TrendingUp } from "lucide-react";
import { type FormEvent, useState } from "react";
import { isNative, post, server, session } from "../api";
import { useMutation } from "@tanstack/react-query";
import { Button, ErrorNotice, TextField } from "../ui";

export function LoginPage({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [address, setAddress] = useState(server.get());
  const login = useMutation({
    mutationFn: async () => {
      if (isNative) {
        if (!/^https:\/\/\S+$/.test(address.trim())) throw new Error("Enter the server address, starting with https://");
        server.set(address);
      }
      return post<{ token: string }>("/auth/login", { username, password });
    },
    onSuccess: ({ token }) => { session.set(token); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); login.mutate(); };
  return (
    <main className="login">
      <form className="card" onSubmit={submit}>
        <div className="brand"><span className="logo"><TrendingUp size={22} /></span><b>SunCMA</b></div>
        <h1>Sign in</h1>
        {isNative && <TextField label="Server address" value={address} onValue={setAddress} type="url" inputMode="url" placeholder="https://" required />}
        <TextField label="Username" value={username} onValue={setUsername} autoComplete="username" autoCapitalize="none" required />
        <TextField label="Password" value={password} onValue={setPassword} type="password" autoComplete="current-password" required />
        <ErrorNotice error={login.error} />
        <Button type="submit" kind="primary" icon={LogIn} busy={login.isPending}>Sign in</Button>
      </form>
    </main>
  );
}
