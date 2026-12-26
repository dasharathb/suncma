import { hashSecret } from "./auth.ts";
import { type Db, one, rows, transaction, type Tx } from "./db.ts";

export interface NewStore {
  name?: string; timezone?: string; machines?: string;
  username?: string; firstName?: string; lastName?: string; password?: string; pin?: string;
}

async function insertStore(tx: Tx, s: NewStore): Promise<void> {
  const clean = (v?: string) => v?.trim() || undefined;
  const [name, username, first, last] = [s.name, s.username, s.firstName, s.lastName].map(clean);
  const timezone = clean(s.timezone) ?? "America/New_York";
  if (!name || !username || !first || !last) throw new Error("A new store needs a name, and the manager's username, first name and last name");
  if (!s.password || s.password.length < 10) throw new Error("The manager's password must be at least 10 characters");
  if (!s.pin || !/^\d{4}$/.test(s.pin)) throw new Error("The manager's PIN must be 4 digits");
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { throw new Error(`"${timezone}" is not a time zone. Use a name like America/New_York`); }
  const [store] = await rows<{ id: number }>(tx,
    "INSERT INTO stores (name, receipt_name, timezone) VALUES ($1, $1, $2) RETURNING id", [name, timezone]);
  await rows(tx, `INSERT INTO staff (store_id, username, first_name, last_name, role, password_hash, pin_hash)
                  VALUES ($1, lower($2), $3, $4, 'manager', $5, $6)`,
    [store!.id, username, first, last, await hashSecret(s.password), await hashSecret(s.pin)]);
  for (const [i, machine] of (s.machines ?? "").split(",").map((m) => m.trim()).filter(Boolean).entries())
    await rows(tx, "INSERT INTO machines (store_id, number, name) VALUES ($1, $2, $3)", [store!.id, i + 1, machine]);
}

export const createStore = (db: Db, s: NewStore): Promise<void> => transaction(db, (tx) => insertStore(tx, s));

/**
 * On a new host there may be no command line to run create-store from, so the first start can take the store from SETUP_ settings.
 * Does nothing once any store exists. Bad settings stop the start, so the mistake is seen instead of leaving no way to sign in.
 */
export async function setUpFirstStore(db: Db, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const name = env.SETUP_STORE_NAME?.trim();
  if (!name) return null;
  return transaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(724025)"); // two copies may start together during a deploy
    if (await one(tx, "SELECT 1 FROM stores")) return null;
    await insertStore(tx, {
      name, timezone: env.SETUP_TIMEZONE, machines: env.SETUP_MACHINES, username: env.SETUP_USERNAME,
      firstName: env.SETUP_FIRST_NAME, lastName: env.SETUP_LAST_NAME, password: env.SETUP_PASSWORD, pin: env.SETUP_PIN,
    });
    return name;
  });
}
