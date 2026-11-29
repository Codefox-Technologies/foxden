import { eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "@/common/crypto";
import type { DbOrTx } from "@/db/client";
import { googleConnections } from "@/db/schema";
import { refreshAccessToken, type TokenResponse } from "./oauth";
import { GoogleNotConnected } from "./types";

interface TokenCache {
  refreshToken: string;
  accessToken: string;
  /** epoch ms when accessToken expires (with 60s safety margin). */
  expiresAt: number;
}

export interface GoogleConnectionInfo {
  connected: boolean;
  accountEmail: string | null;
  /** Background auto-sync bookkeeping. Nothing rendered these until now, which
   * is how a backfill that never advanced past its first chunk stayed invisible. */
  autoSyncAt: Date | null;
  autoSyncNote: string | null;
  /** Index of the next contact chunk a first-run backfill will pull; null when
   * no backfill is in flight. */
  backfillCursor: number | null;
}

export async function connectionStatus(
  tx: DbOrTx,
  userId: string,
): Promise<GoogleConnectionInfo> {
  const row = (
    await tx.select().from(googleConnections).where(eq(googleConnections.userId, userId)).limit(1)
  )[0];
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
  tokens: TokenResponse,
  accountEmail: string | null,
): Promise<void> {
  const existing = (
    await tx.select().from(googleConnections).where(eq(googleConnections.userId, userId)).limit(1)
  )[0];
  // Google only returns refresh_token on first consent — keep the old one
  // when a re-connect omits it.
  let refreshToken = tokens.refresh_token ?? null;
  if (!refreshToken && existing) {
    const prior = JSON.parse(decryptSecret(existing.tokenCache, "google-token")) as TokenCache;
    refreshToken = prior.refreshToken;
  }
  if (!refreshToken) throw new Error("Google returned no refresh token; retry with prompt=consent");

  const cache: TokenCache = {
    refreshToken,
    accessToken: tokens.access_token,
    expiresAt: Date.now() + (tokens.expires_in - 60) * 1000,
  };
  const encrypted = encryptSecret(JSON.stringify(cache), "google-token");
  const scopes = tokens.scope ?? "";
  if (existing) {
    await tx
      .update(googleConnections)
      .set({ tokenCache: encrypted, accountEmail, scopes, updatedAt: new Date() })
      .where(eq(googleConnections.userId, userId));
  } else {
    await tx
      .insert(googleConnections)
      .values({ userId, tokenCache: encrypted, accountEmail, scopes });
  }
}

export async function deleteConnection(tx: DbOrTx, userId: string): Promise<void> {
  await tx.delete(googleConnections).where(eq(googleConnections.userId, userId));
}

/**
 * Valid access token for the user, refreshing (and re-persisting)
 * silently when expired. Throws GoogleNotConnected when there is no
 * stored connection.
 */
export async function getAccessToken(
  tx: DbOrTx,
  userId: string,
): Promise<{ accessToken: string; accountEmail: string | null }> {
  const row = (
    await tx.select().from(googleConnections).where(eq(googleConnections.userId, userId)).limit(1)
  )[0];
  if (!row) throw new GoogleNotConnected();
  const cache = JSON.parse(decryptSecret(row.tokenCache, "google-token")) as TokenCache;

  if (cache.expiresAt > Date.now()) {
    return { accessToken: cache.accessToken, accountEmail: row.accountEmail };
  }
  const refreshed = await refreshAccessToken(cache.refreshToken);
  const next: TokenCache = {
    refreshToken: refreshed.refresh_token ?? cache.refreshToken,
    accessToken: refreshed.access_token,
    expiresAt: Date.now() + (refreshed.expires_in - 60) * 1000,
  };
  await tx
    .update(googleConnections)
    .set({
      tokenCache: encryptSecret(JSON.stringify(next), "google-token"),
      updatedAt: new Date(),
    })
    .where(eq(googleConnections.userId, userId));
  return { accessToken: next.accessToken, accountEmail: row.accountEmail };
}
