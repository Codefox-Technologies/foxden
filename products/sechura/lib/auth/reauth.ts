import { sql } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";

export const reauthPath = (what: string, next?: string | null) => `/reauth?${what}${next ? `&next=${encodeURIComponent(next)}` : ""}`;

/**
 * Only the SAME person restamps `authed_at`, which `recentAuth` is judged from: someone else's credentials
 * never refresh this session.
 */
export async function stampReauth(tx: Tx, sessionToken: string, principalId: Id): Promise<boolean> {
  return stampReauthByDigest(tx, sha256Hex(sessionToken), principalId);
}

export async function stampReauthByDigest(tx: Tx, digest: string, principalId: Id): Promise<boolean> {
  const row = await one(tx, sql`
    UPDATE session SET authed_at = now()
    WHERE id = ${digest} AND principal_id = ${principalId} AND expires_at > now()
    RETURNING 1`);
  return !!row;
}
