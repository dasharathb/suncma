import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

pg.types.setTypeParser(20, Number); // SUM() and COUNT() come back as bigint; ours stay well inside 2^53

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = Pick<pg.Pool, "query"> | pg.PoolClient;

export function connect(url = process.env.DATABASE_URL ?? "postgres://suncma:suncma@localhost:5432/suncma"): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // A database restart drops idle connections. Without a listener that would stop the whole server.
  pool.on("error", (e) => console.error("Idle database connection lost:", e.message));
  return pool;
}

export async function rows<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await (db as pg.Pool).query(sql, params)).rows as T[];
}

export async function one<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await rows<T>(db, sql, params))[0];
}

export async function transaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  let broken = false;
  try {
    await tx.query("BEGIN");
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (e) {
    await tx.query("ROLLBACK").catch(() => { broken = true; });
    throw e;
  } finally {
    tx.release(broken);
  }
}

const migrationsDir = () => process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL("../migrations/", import.meta.url));

export async function migrate(db: Db): Promise<string[]> {
  return transaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(724024)");
    await tx.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await rows<{ name: string }>(tx, "SELECT name FROM schema_migrations")).map((r) => r.name));
    const files = (await readdir(migrationsDir())).filter((f) => f.endsWith(".sql") && !done.has(f)).sort();
    for (const f of files) {
      await tx.query(await readFile(`${migrationsDir()}/${f}`, "utf8"));
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
    }
    return files;
  });
}
