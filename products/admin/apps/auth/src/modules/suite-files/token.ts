import { randomBytes } from "node:crypto";
import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { purposeKey } from "@/common/crypto";
import { TRANSFER_TOKEN_TTL_MS } from "@/suite-mcp/files";

/**
 * A token is `<file id>.<jti>.<expires ms>.<signature>`, an HMAC under the `suite_file` purpose key that binds
 * it to one direction, one file and that file's owner. The owner is not in the token: it is read from the file
 * row and must match what was signed. It lives 15 minutes and is single-use, by its jti's row
 * (`redeemTransferToken` and `completeUpload` in `service.ts`).
 */

export type TransferKind = "upload" | "download";

const tokens = createCapabilityTokens({
  // As hex, because the helper takes a string secret; the derivation stays the keyring's own.
  secret: () => purposeKey("suite_file").toString("hex"),
  namespace: "suite-file",
});

const SHAPE = /^(fil_[a-z0-9]{1,60})\.([A-Za-z0-9_-]{22})\.(\d{13,16})\.([A-Za-z0-9_-]{43})$/;

interface TransferClaims {
  fileId: string;
  jti: string;
  expiresMs: number;
}

export function mintTransferToken(
  kind: TransferKind,
  fileId: string,
  ownerIdentityId: string,
  now = Date.now(),
): { token: string; expiresAt: Date } {
  const jti = randomBytes(16).toString("base64url");
  const expiresMs = now + TRANSFER_TOKEN_TTL_MS;
  const sig = tokens.mint([kind, fileId, ownerIdentityId, jti], { expiresMs });
  return { token: `${fileId}.${jti}.${expiresMs}.${sig}`, expiresAt: new Date(expiresMs) };
}

/** Before anything is trusted: null for what is not one. */
export function parseTransferToken(token: string): (TransferClaims & { signature: string }) | null {
  const m = SHAPE.exec(token);
  if (!m) return null;
  const expiresMs = Number(m[3]);
  if (!Number.isSafeInteger(expiresMs)) return null;
  return { fileId: m[1]!, jti: m[2]!, expiresMs, signature: m[4]! };
}

/** Constant time on the signature. Does not redeem: that is the database's, in the same request. */
export function verifyTransferToken(
  token: string,
  kind: TransferKind,
  ownerIdentityId: string,
  now = Date.now(),
): TransferClaims | null {
  const parsed = parseTransferToken(token);
  if (!parsed || parsed.expiresMs <= now) return null;
  const ok = tokens.verify([kind, parsed.fileId, ownerIdentityId, parsed.jti], parsed.signature, { expiresMs: parsed.expiresMs });
  return ok ? { fileId: parsed.fileId, jti: parsed.jti, expiresMs: parsed.expiresMs } : null;
}
