import { parseArgs } from "node:util";
import { hashSecret } from "./auth.ts";
import { type Db, connect, migrate, rows, transaction } from "./db.ts";
import { DEMO, seed } from "./seed.ts";

/** Sets up a real, empty store with its first manager. */
async function createStore(db: Db): Promise<void> {
  const { values: v } = parseArgs({
    args: process.argv.slice(3),
    options: {
      name: { type: "string" }, timezone: { type: "string", default: "America/New_York" }, machines: { type: "string", default: "" },
      username: { type: "string" }, "first-name": { type: "string" }, "last-name": { type: "string" },
    },
  });
  const { MANAGER_PASSWORD: password, MANAGER_PIN: pin } = process.env;
  if (!v.name || !v.username || !v["first-name"] || !v["last-name"]) throw new Error("--name, --username, --first-name and --last-name are required");
  if (!password || password.length < 10) throw new Error("Set MANAGER_PASSWORD to at least 10 characters");
  if (!pin || !/^\d{4}$/.test(pin)) throw new Error("Set MANAGER_PIN to 4 digits");
  new Intl.DateTimeFormat("en-US", { timeZone: v.timezone }); // throws on an unknown zone
  const hashes = [await hashSecret(password), await hashSecret(pin)];
  await transaction(db, async (tx) => {
    const [store] = await rows<{ id: number }>(tx,
      "INSERT INTO stores (name, receipt_name, timezone) VALUES ($1, $1, $2) RETURNING id", [v.name, v.timezone]);
    await rows(tx, `INSERT INTO staff (store_id, username, first_name, last_name, role, password_hash, pin_hash)
                    VALUES ($1, lower($2), $3, $4, 'manager', $5, $6)`, [store!.id, v.username, v["first-name"], v["last-name"], ...hashes]);
    for (const [i, name] of v.machines!.split(",").map((s) => s.trim()).filter(Boolean).entries())
      await rows(tx, "INSERT INTO machines (store_id, number, name) VALUES ($1, $2, $3)", [store!.id, i + 1, name]);
  });
  console.log(`Created ${v.name}. Sign in as ${v.username} and open the first period.`);
}

const command = process.argv[2];
const db = connect();
try {
  if (command === "reset") {
    const names = await rows<{ is_demo: boolean }>(db, "SELECT is_demo FROM stores").catch(() => []);
    if (names.some((s) => !s.is_demo) && !process.argv.includes("--force"))
      throw new Error("This database holds a real store. Add --force if you really want to erase it.");
    await rows(db, "DROP SCHEMA public CASCADE");
    await rows(db, "CREATE SCHEMA public");
  }
  if (!["migrate", "seed", "reset", "create-store"].includes(command ?? "")) throw new Error("Use one of: migrate, seed, reset, create-store");
  const applied = await migrate(db);
  console.log(applied.length ? `Applied ${applied.join(", ")}` : "Schema is up to date");
  if (command === "create-store") await createStore(db);
  if (command === "seed" || command === "reset") {
    await seed(db);
    console.log(`Demo store ready. Sign in as ${DEMO.username} / ${DEMO.password}, PIN ${DEMO.pin}`);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
