import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import type { DbOrTx } from "@/lib/db/client";
import { apiKeys } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type ApiKeyRow = typeof apiKeys.$inferSelect;

/** `pfk_` + a 32-char `newToken()` — the only shape a Pampas key ever has. */
export const keyPlaintextShape = /^pfk_[A-Za-z0-9_-]{32}$/;

const keys = createApiKeyStore({
  table: {
    table: apiKeys,
    digest: "digestSha256",
  },
  newId: () => newId("key"),
  mintPrefix: "pfk_",
  newSecret: newToken,
  digest: sha256Hex,
  shape: keyPlaintextShape,
});

export async function createApiKey(
  dbx: DbOrTx,
  opts: { label: string; createdBy: string; scope: "read" | "readwrite" },
): Promise<{ id: string; key: string }> {
  const { id, key } = await keys.mint(dbx, {
    label: opts.label,
    createdBy: opts.createdBy,
    scope: opts.scope,
  });
  return { id, key }; // plaintext leaves this function exactly once
}

export async function verifyBearer(
  dbx: DbOrTx,
  token: string,
): Promise<{ ok: true; key: ApiKeyRow } | { ok: false; cause: "malformed" | "unknown" | "revoked" }> {
  const result = await keys.authenticate(dbx, token);
  // lastUsedAt is bumped only on acceptance — the Corsac lesson (corsac
  // lib/api/keys.ts): bumping first made a dead key keep refreshing it in
  // Settings.
  return result.ok ? { ok: true, key: result.row } : { ok: false, cause: result.reason };
}

/** Soft revoke — sets `revokedAt`, never deletes; the row stays for the audit trail. */
export async function revokeApiKey(dbx: DbOrTx, id: string): Promise<void> {
  await keys.revoke(dbx, id);
}
