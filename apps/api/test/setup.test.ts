import { afterEach, beforeEach, expect, test } from "vitest";
import { buildApp } from "../src/app.ts";
import { rows } from "../src/db.ts";
import { setUpFirstStore } from "../src/store.ts";
import { type Harness, start } from "./helpers.ts";

let h: Harness;
beforeEach(async () => { h = await start(); });
afterEach(async () => { delete process.env.CLIENT_IP_HEADER; await h.close(); });

const settings = {
  SETUP_STORE_NAME: "Corner Store", SETUP_USERNAME: "Owner", SETUP_FIRST_NAME: "Ada", SETUP_LAST_NAME: "Lee",
  SETUP_PASSWORD: "long-enough-1", SETUP_PIN: "1357", SETUP_MACHINES: "Atlas, Nova",
};
const emptyDatabase = () => rows(h.db, "TRUNCATE stores RESTART IDENTITY CASCADE");

test("the first start creates the store once, and its manager can sign in", async () => {
  await emptyDatabase();
  const both = await Promise.all([setUpFirstStore(h.db, settings), setUpFirstStore(h.db, settings)]);
  expect(both.filter(Boolean)).toEqual(["Corner Store"]);
  const login = await h.app.inject({ method: "POST", url: "/api/auth/login", payload: { username: "owner", password: "long-enough-1" } });
  expect(login.statusCode).toBe(200);
  expect(await rows(h.db, "SELECT number, name FROM machines ORDER BY number")).toEqual([{ number: 1, name: "Atlas" }, { number: 2, name: "Nova" }]);
});

test("setup leaves an existing store alone and refuses bad settings", async () => {
  expect(await setUpFirstStore(h.db, settings)).toBeNull();
  await emptyDatabase();
  expect(await setUpFirstStore(h.db, {})).toBeNull();
  await expect(setUpFirstStore(h.db, { ...settings, SETUP_PIN: "12" })).rejects.toThrow("PIN must be 4 digits");
  await expect(setUpFirstStore(h.db, { ...settings, SETUP_TIMEZONE: "Mars/Base" })).rejects.toThrow("not a time zone");
  expect(await rows(h.db, "SELECT 1 FROM stores")).toHaveLength(0);
});

test("the sign-in limit counts each visitor behind a proxy separately", async () => {
  process.env.CLIENT_IP_HEADER = "CF-Connecting-IP";
  const app = await buildApp(h.db);
  const attempt = async (ip: string) => (await app.inject({
    method: "POST", url: "/api/auth/login", headers: { "cf-connecting-ip": ip }, payload: { username: "nobody", password: "wrong-password" },
  })).statusCode;
  for (let i = 0; i < 10; i++) await attempt("203.0.113.1");
  expect(await attempt("203.0.113.1")).toBe(429);
  expect(await attempt("203.0.113.2")).toBe(401);
  await app.close();
});
