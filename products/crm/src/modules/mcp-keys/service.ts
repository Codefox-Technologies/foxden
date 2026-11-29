import { eq } from "drizzle-orm";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import { type CreatorRefusal, keyCreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { decideAccess } from "@/modules/access/feed";
import { mcpApiKeys, users } from "@/db/schema";

/**
 * Per-user API keys (`fmk_`), the Fennec browser extension's credential
 * (`/api/extension/capture`). The MCP server stopped accepting them on
 * it takes only the codefox gateway's suite token.
 *
 * The raw key (`fmk_<random>`) is returned once by `createApiKey` and never
 * stored — only its HMAC hash (keyed by APP_SECRET) lands in the DB, exactly like
 * a session token. Authentication hashes the presented key the same way and looks
 * it up: an exact hash match is required, so no constant-time compare is needed
 * (the key is high-entropy and the hash is not reversible). A key resolves to its
 * owning user, who becomes the actor for any writes on that request.
 *
 * Mint, list and revoke are the suite's one key store
 * (`@codefox/shared/keys/api-keys.ts`), which Corsac and Pampas share. What
 * stays here is Fennec's: the `fmk_` prefix, the purpose-keyed digest its rows
 * are stored under, and the authentication below — which resolves the owner in
 * the same query, so it is written against the store's digest rather than its
 * `authenticate`.
 */

export interface McpApiKeyRow {
  id: string;
  label: string;
  prefix: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

const keys = createApiKeyStore({
  table: {
    table: mcpApiKeys,
    digest: "tokenHash",
    prefix: "prefix",
  },
  newId: () => newId("mak"),
  mintPrefix: "fmk_",
  newSecret: generateToken,
  digest: (token: string) => hashToken(token, "mcp-api-key"),
});

/**
 * Mint a new key for `userId`. Returns the RAW key (show it once to the user —
 * it can never be recovered) plus the stored row for immediate display.
 */
export async function createApiKey(
  db: DbOrTx,
  userId: string,
  label: string,
): Promise<{ token: string; row: McpApiKeyRow }> {
  const { id, key, prefix, createdAt } = await keys.mint(db, { userId, label });
  return {
    token: key,
    row: { id, label, prefix, lastUsedAt: null, revokedAt: null, createdAt },
  };
}

/** All of a user's keys (active + revoked), newest first. Never returns hashes. */
export async function listApiKeys(db: DbOrTx, userId: string): Promise<McpApiKeyRow[]> {
  return keys.list<McpApiKeyRow>(db, {
    columns: {
      id: mcpApiKeys.id,
      label: mcpApiKeys.label,
      prefix: mcpApiKeys.prefix,
      lastUsedAt: mcpApiKeys.lastUsedAt,
      revokedAt: mcpApiKeys.revokedAt,
      createdAt: mcpApiKeys.createdAt,
    },
    where: eq(mcpApiKeys.userId, userId),
  });
}

/**
 * Revoke a key. Scoped to `userId` so a user can only revoke their own keys, and
 * only touches a still-active key (the `isNull(revokedAt)` guard makes re-revoking
 * a no-op). Kept in the table for history rather than deleted. Returns whether a
 * key was actually revoked — callers gate their audit log on this so a request
 * for a missing/foreign/already-revoked id doesn't forge an audit entry.
 */
export async function revokeApiKey(
  db: DbOrTx,
  userId: string,
  id: string,
): Promise<boolean> {
  return keys.revoke(db, id, { scope: eq(mcpApiKeys.userId, userId) });
}

/**
 * Resolve a presented raw key to the user it authenticates, or null. Fail-closed:
 * an unknown, revoked or disabled key returns null. A live key whose owner may no
 * longer use Fennec returns `{ refused }`, the suite's creator gate
 * (`@codefox/shared/keys/creator-gate.ts`): the owner disabled on People, or
 * denied by Codefox Admin's access feed under `ACCESS_ENFORCEMENT=enforce`, is
 * `creator_off`. Touches `lastUsedAt` best-effort (never blocks or fails auth),
 * and only for a key it accepts.
 */
export async function authenticateApiKey(
  db: DbOrTx,
  token: string,
): Promise<{ userId: string; role: string; keyId: string } | { refused: CreatorRefusal } | null> {
  if (!token) return null;
  const tokenHash = keys.digest(token);
  const row = (
    await db
      .select({
        id: mcpApiKeys.id,
        userId: mcpApiKeys.userId,
        // The owner's role travels with the resolved key so the MCP server can
        // gate admin-only tools (jobs, automations, team activity) exactly like
        // the UI does — a member's key can never reach an admin-only surface.
        role: users.role,
        revokedAt: mcpApiKeys.revokedAt,
        // Admin's `key.disable` directive parks the key without revoking it.
        // Auth still refuses so admin's soft lever short-circuits before the
        // MCP dispatch even asks the directive state — defence in depth.
        keyDisabledAt: mcpApiKeys.disabledAt,
        userDisabledAt: users.disabledAt,
      })
      .from(mcpApiKeys)
      .innerJoin(users, eq(users.id, mcpApiKeys.userId))
      .where(eq(mcpApiKeys.tokenHash, tokenHash))
      .limit(1)
  )[0];
  if (!row || row.revokedAt || row.keyDisabledAt) return null;
  // The owner was read in the join above (the inner join is why a key whose
  // owner row is gone answers null, as an unknown key, before it gets here).
  const refused = await keyCreatorRefusal(row.userId, {
    findCreator: async () => row,
    isSwitchedOff: (owner) => Boolean(owner.userDisabledAt),
    decideAccess,
  });
  if (refused) return { refused };
  await keys.touch(db, row.id).catch(() => {});
  return { userId: row.userId, role: row.role, keyId: row.id };
}
