import { parseArgs } from "node:util";
import { type Db, connect, migrate, rows } from "./db.ts";
import { DEMO, seed } from "./seed.ts";
import { createStore } from "./store.ts";

/** Sets up a real, empty store with its first manager. */
async function fromArguments(db: Db): Promise<void> {
  const { values: v } = parseArgs({
    args: process.argv.slice(3),
    options: {
      name: { type: "string" }, timezone: { type: "string" }, machines: { type: "string" },
      username: { type: "string" }, "first-name": { type: "string" }, "last-name": { type: "string" },
    },
  });
  await createStore(db, {
    name: v.name, timezone: v.timezone, machines: v.machines, username: v.username, firstName: v["first-name"], lastName: v["last-name"],
    password: process.env.MANAGER_PASSWORD, pin: process.env.MANAGER_PIN,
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
  if (command === "create-store") await fromArguments(db);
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
