import { eq } from "drizzle-orm";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import { type CreatorRefusal, keyCreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { decideAccess } from "@/modules/access/feed";
import { mcpApiKeys, users } from "@/db/schema";

/**
 * Keys (`fmk_`) are the browser extension's credential only; the tool endpoint does not accept them. The
 * raw key is returned once and never stored: only its HMAC hash (keyed by APP_SECRET) is. An exact hash
 * match needs no constant-time compare, since the key is high-entropy. Authentication is written here, not
 * through the shared store's `authenticate`, so it can resolve the owner in the same query.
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

/** Returns the raw key once: it can never be recovered. */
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

/** Never returns hashes. */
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
 * Scoped to `userId`, so a user can only revoke their own keys. Returns whether a key was actually
 * revoked: callers gate their audit entry on it, so a missing, foreign or already revoked id writes none.
 */
export async function revokeApiKey(
  db: DbOrTx,
  userId: string,
  id: string,
): Promise<boolean> {
  return keys.revoke(db, id, { scope: eq(mcpApiKeys.userId, userId) });
}

/**
 * Fails closed: an unknown, revoked or disabled key returns null. A live key whose owner may no longer use
 * Fennec returns `{ refused }` (`@codefox/shared/keys/creator-gate.ts`). `lastUsedAt` is touched only for
 * an accepted key, and never blocks or fails auth.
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
        // The owner's role travels with the key, so a member's key can never reach an admin-only surface.
        role: users.role,
        revokedAt: mcpApiKeys.revokedAt,
        // Admin's `key.disable` directive parks the key without revoking it, and auth refuses it here too.
        keyDisabledAt: mcpApiKeys.disabledAt,
        userDisabledAt: users.disabledAt,
      })
      .from(mcpApiKeys)
      .innerJoin(users, eq(users.id, mcpApiKeys.userId))
      .where(eq(mcpApiKeys.tokenHash, tokenHash))
      .limit(1)
  )[0];
  if (!row || row.revokedAt || row.keyDisabledAt) return null;
  // The inner join above answers null for a key whose owner row is gone, as for an unknown key.
  const refused = await keyCreatorRefusal(row.userId, {
    findCreator: async () => row,
    isSwitchedOff: (owner) => Boolean(owner.userDisabledAt),
    decideAccess,
  });
  if (refused) return { refused };
  await keys.touch(db, row.id).catch(() => {});
  return { userId: row.userId, role: row.role, keyId: row.id };
}
