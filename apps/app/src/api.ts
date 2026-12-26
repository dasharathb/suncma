import { Capacitor } from "@capacitor/core";

export const isNative = Capacitor.isNativePlatform();
const TOKEN = "suncma.token";
const SERVER = "suncma.server";

export const server = {
  get: () => localStorage.getItem(SERVER) ?? import.meta.env.VITE_API_URL ?? "",
  set: (url: string) => localStorage.setItem(SERVER, url.trim().replace(/\/+$/, "")),
};
export const session = {
  get: () => localStorage.getItem(TOKEN),
  set: (token: string | null) => (token ? localStorage.setItem(TOKEN, token) : localStorage.removeItem(TOKEN)),
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

let onSignedOut = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const token = session.get();
  const isFile = body instanceof Blob;
  let res: Response;
  try {
    res = await fetch(`${server.get()}/api${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": isFile ? body.type : "application/json" }),
      },
      body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "offline", "Can't reach the server. Check the connection and try again.");
  }
  if (res.ok) return res;
  const { error } = await res.json().catch(() => ({ error: null }));
  if (res.status === 401 && error?.code === "signed_out") { session.set(null); onSignedOut(); }
  throw new ApiError(res.status, error?.code ?? "server", error?.message ?? "The server did not answer properly. Try again.");
}

export const get = async <T>(path: string): Promise<T> => (await send("GET", path)).json();
export const post = async <T = unknown>(path: string, body: unknown = {}): Promise<T> => (await send("POST", path, body)).json();
export const put = async <T = unknown>(path: string, body: unknown): Promise<T> => (await send("PUT", path, body)).json();
export const patch = async <T = unknown>(path: string, body: unknown): Promise<T> => (await send("PATCH", path, body)).json();

/** crypto.randomUUID needs https, and a store may serve this over plain http on its own network. */
export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
