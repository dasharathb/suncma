import { defineConfig } from "@playwright/test";

const db = process.env.E2E_DATABASE_URL ?? "postgres://suncma:suncma@localhost:5432/suncma_test";
if (!new URL(db).pathname.includes("test")) throw new Error("E2E_DATABASE_URL must name a database containing 'test': it gets erased");

export default defineConfig({
  testDir: "e2e",
  workers: 1, // the flows build on one shared demo store
  timeout: 60_000,
  use: { baseURL: "http://localhost:3100", viewport: { width: 1440, height: 960 }, screenshot: "only-on-failure", launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
  webServer: {
    command: "node apps/api/dist/cli.js reset && node apps/api/dist/server.js",
    url: "http://localhost:3100/api/health", env: { DATABASE_URL: db, PORT: "3100" }, reuseExistingServer: false,
  },
});
