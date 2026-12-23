/**
 * Never use this for a key that encrypts stored data: rotating the root would strand what it sealed.
 * `node:crypto`, so kept out of the zod-only `./env` entry that edge bundles import.
 */

import { createHmac } from "node:crypto";

/** HMAC-SHA256(root, `codefox:<purpose>`), base64url — 43 characters, clear of the suite's 32 floor. */
export function deriveSubkey(root: string, purpose: string): string {
  if (!root) throw new Error("deriveSubkey needs a root secret");
  if (!purpose) throw new Error("deriveSubkey needs a purpose");
  return createHmac("sha256", root).update(`codefox:${purpose}`, "utf8").digest("base64url");
}
