import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // PGlite instances are memory hungry; run files one after another for stability.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DB_DRIVER: "pglite",
      CONFIRMATION_TTL_SECONDS: "300",
      SIM_MODE: "fast",
    },
  },
});
