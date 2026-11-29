import { createHash } from "node:crypto";
import { randomId } from "../ids/random.ts";

/** Alphanumeric only, so a token survives URLs, QR codes and double-click select. */
export const TOKEN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const newToken = (): string => randomId(32, TOKEN_ALPHABET);

/** How session/reset/invite tokens are stored at rest. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
