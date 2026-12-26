import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { connect, migrate } from "./db.ts";
import { setUpFirstStore } from "./store.ts";

const db = connect();
const applied = await migrate(db);
const created = await setUpFirstStore(db);
const app = await buildApp(db, {
  logger: true,
  webDir: process.env.WEB_DIR ?? fileURLToPath(new URL("../../app/dist", import.meta.url)),
  corsOrigins: process.env.CORS_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean),
});
if (applied.length) app.log.info({ applied }, "migrations applied");
if (created) app.log.info(`Created the store "${created}". The SETUP_ settings can be deleted now.`);
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? "0.0.0.0" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
