import { defineConfig } from "vitest/config";
// All files share one test database, so they run one after another.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 } });
