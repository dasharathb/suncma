import type { Activity, Home, Machine, MachineDetail, Me, Player, PlayerDetail, TransactionDetail, WinSlip } from "@suncma/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { get, newKey } from "./api";

export const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;

const enc = encodeURIComponent;
export const useHome = () => useQuery({ queryKey: ["home"], queryFn: () => get<Home>("/home") });
export const useMachines = () => useQuery({ queryKey: ["machines"], queryFn: () => get<Machine[]>("/machines") });
export const useMachine = (id: number) => useQuery({ queryKey: ["machines", id], queryFn: () => get<MachineDetail>(`/machines/${id}`) });
export const usePlayers = (q = "", status = "") =>
  useQuery({ queryKey: ["players", q, status], queryFn: () => get<Player[]>(`/players?q=${enc(q)}&status=${status}`), placeholderData: (p) => p });
export const usePlayer = (id: number | null) =>
  useQuery({ queryKey: ["player", id], queryFn: () => get<PlayerDetail>(`/players/${id}`), enabled: !!id });
export const useSlips = (q = "", status = "") =>
  useQuery({ queryKey: ["slips", q, status], queryFn: () => get<WinSlip[]>(`/win-slips?q=${enc(q)}&status=${status}`), placeholderData: (p) => p });
export const useActivity = (date: string) =>
  useQuery({ queryKey: ["activity", date], queryFn: () => get<Activity>(`/activity${date ? `?date=${date}` : ""}`) });
export const useTransaction = (id: number) =>
  useQuery({ queryKey: ["transaction", id], queryFn: () => get<TransactionDetail>(`/transactions/${id}`) });

/** A write. Any write can move totals shown elsewhere, so everything on screen is refreshed after it. */
export function useAction<A, R>(fn: (arg: A) => Promise<R>, onDone?: (result: R) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (result) => { onDone?.(result); await client.invalidateQueries(); },
    onError: () => client.invalidateQueries(),
  });
}

/**
 * One key per intended posting. Pressing the button again after a lost connection reuses the key,
 * so the server can tell a retry from a second transaction. Editing the form makes a new key.
 */
export function usePostingKey(form: unknown): string {
  const signature = JSON.stringify(form);
  const held = useRef({ signature, key: newKey() });
  if (held.current.signature !== signature) held.current = { signature, key: newKey() };
  return held.current.key;
}

export function useDebounced<T>(value: T, ms = 200): T {
  const [v, set] = useState(value);
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function useFormat() {
  const { timezone: timeZone } = useMe().store;
  const show = (o: Intl.DateTimeFormatOptions, locale = "en-GB") => (iso: string) => new Date(iso).toLocaleString(locale, { timeZone, ...o });
  const date = (iso: string) => show({ day: "2-digit", month: "short", year: "numeric" })(iso).replace("Sept", "Sep");
  const clock = show({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return {
    timeZone, date, clock,
    longDate: show({ day: "numeric", month: "long", year: "numeric" }),
    fullDate: show({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    time: show({ hour: "2-digit", minute: "2-digit", hour12: true }, "en-US"),
    dateTime: (iso: string) => `${date(iso)} · ${clock(iso)}`,
  };
}
