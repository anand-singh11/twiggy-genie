// Loads .env.local then .env (existing environment variables win). Import first in every script.
import { existsSync } from "node:fs";

for (const f of [".env.local", ".env"]) {
  if (existsSync(f)) {
    try {
      process.loadEnvFile(f);
    } catch {
      /* unreadable file: ignore */
    }
  }
}
