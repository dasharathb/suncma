import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.ts";
import { type Db, connect, migrate, rows } from "../src/db.ts";
import { DEMO, seed } from "../src/seed.ts";

const url = process.env.TEST_DATABASE_URL ?? "postgres://suncma:suncma@localhost:5432/suncma_test";
if (!new URL(url).pathname.includes("test")) throw new Error("TEST_DATABASE_URL must name a database containing 'test': it gets erased");

export interface Harness { db: Db; app: FastifyInstance; call: Call; as: (username: string) => Promise<Call>; close: () => Promise<void> }
export type Call = <T = any>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown) => Promise<{ status: number; body: T }>;

export async function start(): Promise<Harness> {
  const db = connect(url);
  await rows(db, "DROP SCHEMA public CASCADE");
  await rows(db, "CREATE SCHEMA public");
  await migrate(db);
  await seed(db);
  const app = await buildApp(db);
  const as = async (username: string): Promise<Call> => {
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password: DEMO.password } });
    const authorization = `Bearer ${login.json().token}`;
    return async (method, path, body) => {
      const image = Buffer.isBuffer(body);
      const r = await app.inject({
        method, url: `/api${path}`, headers: { authorization, ...(image ? { "content-type": "image/jpeg" } : {}) },
        ...(body === undefined ? {} : { payload: body as object }),
      });
      return { status: r.statusCode, body: r.json() };
    };
  };
  return { db, app, as, call: await as(DEMO.username), close: async () => { await app.close(); await db.end(); } };
}

export const key = () => randomUUID();
export const split = (a: Partial<Record<"lottery" | "gift_card" | "in_store" | "replay", number>>) =>
  ({ lottery: 0, gift_card: 0, in_store: 0, replay: 0, ...a });

/** What the store owes must equal what is in wallets plus slips nobody has claimed. */
export async function owedMatches(db: Db): Promise<boolean> {
  const [r] = await rows<{ owed: number; held: number }>(db,
    `SELECT (SELECT COALESCE(SUM(amount_cents), 0) FROM outstanding) AS owed,
            (SELECT COALESCE(SUM(balance_cents), 0) FROM players) +
            (SELECT COALESCE(SUM(amount_cents), 0) FROM win_slips WHERE status = 'unassigned') AS held`);
  return r!.owed === r!.held;
}
