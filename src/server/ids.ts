import { createHash, randomBytes } from "node:crypto";

/** Short, readable, unguessable-enough identifiers for non-secret records. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

/** High-entropy bearer secrets (tokens, confirmation ids): 192+ bits. */
export function newSecret(prefix: string, bytes = 24): string {
  return `${prefix}_${randomBytes(bytes).toString("base64url")}`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
