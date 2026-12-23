import { eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "@/common/crypto";
import type { DbOrTx } from "@/db/client";
import { microsoftConnections } from "@/db/schema";
import type { GoogleConnectionInfo } from "@/modules/integrations/google/connection";
import { refreshAccessToken, type MicrosoftTokenResponse } from "./oauth";

/**
 * Encrypted, per user. Unlike Google, Entra rotates the refresh token on every refresh: the new one must
 * be written back each time, or the connection dies after about 90 days.
 */

interface TokenCache {
  refreshToken: string;
  accessToken: string;
  /** Epoch ms, with a 60s margin. */
  expiresAt: number;
}

export class MicrosoftNotConnected extends Error {
  constructor(message = "Microsoft 365 account not connected") {
    super(message);
    this.name = "MicrosoftNotConnected";
  }
}

async function rowOf(tx: DbOrTx, userId: string) {
  return (
    await tx.select().from(microsoftConnections).where(eq(microsoftConnections.userId, userId)).limit(1)
  )[0];
}

/** The same shape as Google's status. */
export async function connectionStatus(tx: DbOrTx, userId: string): Promise<GoogleConnectionInfo> {
  const row = await rowOf(tx, userId);
  return {
    connected: Boolean(row),
    accountEmail: row?.accountEmail ?? null,
    autoSyncAt: row?.autoSyncAt ?? null,
    autoSyncNote: row?.autoSyncNote ?? null,
    backfillCursor: row?.backfillCursor ?? null,
  };
}

export async function saveConnection(
  tx: DbOrTx,
  userId: string,
  tokens: MicrosoftTokenResponse,
  accountEmail: string | null,
  tenantId: string,
): Promise<void> {
  const existing = await rowOf(tx, userId);
  let refreshToken = tokens.refresh_token ?? null;
  if (!refreshToken && existing) {
    refreshToken = (JSON.parse(decryptSecret(existing.tokenCache, "microsoft-token")) as TokenCache).refreshToken;
  }
  if (!refreshToken) throw new Error("Microsoft returned no refresh token: offline_access was not granted");
  const cache: TokenCache = {
    refreshToken,
    accessToken: tokens.access_token,
    expiresAt: Date.now() + (tokens.expires_in - 60) * 1000,
  };
  const values = {
    tokenCache: encryptSecret(JSON.stringify(cache), "microsoft-token"),
    accountEmail,
    tenantId,
    scopes: tokens.scope ?? "",
  };
  if (existing) {
    await tx
      .update(microsoftConnections)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(microsoftConnections.userId, userId));
  } else {
    await tx.insert(microsoftConnections).values({ userId, ...values });
  }
}

export async function deleteConnection(tx: DbOrTx, userId: string): Promise<void> {
  await tx.delete(microsoftConnections).where(eq(microsoftConnections.userId, userId));
}

/**
 * When expired it is refreshed and the rotated refresh token saved. Throws MicrosoftNotConnected when
 * there is no stored grant.
 */
export async function getAccessToken(
  tx: DbOrTx,
  userId: string,
): Promise<{ accessToken: string; accountEmail: string | null }> {
  const row = await rowOf(tx, userId);
  if (!row) throw new MicrosoftNotConnected();
  const cache = JSON.parse(decryptSecret(row.tokenCache, "microsoft-token")) as TokenCache;
  if (cache.expiresAt > Date.now()) return { accessToken: cache.accessToken, accountEmail: row.accountEmail };
  const refreshed = await refreshAccessToken(cache.refreshToken);
  const next: TokenCache = {
    refreshToken: refreshed.refresh_token ?? cache.refreshToken,
    accessToken: refreshed.access_token,
    expiresAt: Date.now() + (refreshed.expires_in - 60) * 1000,
  };
  await tx
    .update(microsoftConnections)
    .set({ tokenCache: encryptSecret(JSON.stringify(next), "microsoft-token"), updatedAt: new Date() })
    .where(eq(microsoftConnections.userId, userId));
  return { accessToken: next.accessToken, accountEmail: row.accountEmail };
}

/** The stored key and what it was granted, once it is known to work still: what a copy of the connection needs. */
export async function connectionKey(tx: DbOrTx, userId: string): Promise<{ refreshToken: string; scopes: string[] }> {
  await getAccessToken(tx, userId);
  const [row] = await tx.select().from(microsoftConnections).where(eq(microsoftConnections.userId, userId)).limit(1);
  const cache = JSON.parse(decryptSecret(row!.tokenCache, "microsoft-token")) as TokenCache;
  return { refreshToken: cache.refreshToken, scopes: row!.scopes.split(/\s+/).filter(Boolean) };
}
