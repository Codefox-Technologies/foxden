import { randomBytes } from "node:crypto";
import { createCapabilityTokens } from "@codefox/shared/crypto/capability-token.ts";
import { purposeKey } from "@/common/crypto";
import { TRANSFER_TOKEN_TTL_MS } from "@/suite-mcp/files";

/**
 * The `foxden` gateway's file transfer tokens: what `PUT /api/suite/files/upload/<token>` and
 * `GET /api/suite/files/download/<token>` take instead of a sign-in, so an agent with a shell can
 * `curl -T` a local file up, or fetch one down, without its bytes going through the model.
 *
 * A token is `<file id>.<jti>.<expires ms>.<signature>`. The signature is an HMAC under the
 * `suite_file` purpose key (`common/crypto.ts`, derived from APP_SECRET: no new variable) over
 * `suite-file:<kind>:<file id>:<owner identity id>:<jti>:<expires ms>`, so one token is bound to one
 * direction, one file and that file's owner; the owner is not in the token, it is read from the file
 * row and must match what was signed. The token expires after `TRANSFER_TOKEN_TTL_MS` (15 minutes)
 * and is single-use: redeeming it records its jti (`suite_file_tokens`), and a second redemption is
 * refused by that row's primary key (`redeemTransferToken` in `service.ts`). An upload token is
 * redeemed only by the transaction that stores its bytes (`completeUpload`), so a failed upload does
 * not spend it.
 */

export type TransferKind = "upload" | "download";

const tokens = createCapabilityTokens({
  // The purpose key as hex: the capability helper takes a string secret, and this keeps the
  // derivation the keyring's own (`codefox-auth:suite_file:v1`).
  secret: () => purposeKey("suite_file").toString("hex"),
  namespace: "suite-file",
});

const SHAPE = /^(fil_[a-z0-9]{1,60})\.([A-Za-z0-9_-]{22})\.(\d{13,16})\.([A-Za-z0-9_-]{43})$/;

export interface TransferClaims {
  fileId: string;
  jti: string;
  expiresMs: number;
}

/** A token for `kind` on this file and owner, valid for 15 minutes from `now`. */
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

/** The claims a token's shape carries, before anything is trusted: null for what is not one. */
export function parseTransferToken(token: string): (TransferClaims & { signature: string }) | null {
  const m = SHAPE.exec(token);
  if (!m) return null;
  const expiresMs = Number(m[3]);
  if (!Number.isSafeInteger(expiresMs)) return null;
  return { fileId: m[1]!, jti: m[2]!, expiresMs, signature: m[4]! };
}

/**
 * Whether `token` is a live, genuine `kind` token for this file and owner. Constant time on the
 * signature; false for an expired token, another direction, another file or another owner. Does not
 * redeem: that is the database's, in the same request.
 */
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
