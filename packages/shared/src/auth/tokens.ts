import { createHash } from "node:crypto";
import { randomId } from "../ids/random.ts";

/** Alphanumeric only, so a token survives URLs, QR codes and double-click select. */
export const TOKEN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const newToken = (): string => randomId(32, TOKEN_ALPHABET);

/** SHA-256 as lowercase hex: how session/reset/invite tokens are stored at rest, and a file's or a text's content hash. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}
