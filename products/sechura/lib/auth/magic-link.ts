import { sql } from "drizzle-orm";
import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { one, withCommandTx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { admitByEmail, canAdmitEmail } from "./session";

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const MAX_LINKS_PER_HOUR = 5;

/**
 * Null for an address that may not sign in; the caller must answer the same way either way (no account
 * enumeration). Nothing is created for a newcomer until the link is used.
 */
export async function requestMagicLink(email: string, allowedDomains: string[]): Promise<{ token: string } | null> {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return null;
  return withCommandTx(async (tx) => {
    if (!(await canAdmitEmail(tx, address, allowedDomains))) return null;
    // One request per address at a time: a burst read "under the cap" in parallel and all sent.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sechura_magic_link:${address}`}, 0))`);
    const recent = await one<{ n: number }>(tx, sql`
      SELECT count(*)::int AS n FROM magic_link WHERE email = ${address} AND created_at > now() - interval '1 hour'`);
    if ((recent?.n ?? 0) >= MAX_LINKS_PER_HOUR) return null;
    const token = `mlk_${newToken()}`;
    await tx.execute(sql`
      INSERT INTO magic_link (id, email, expires_at)
      VALUES (${sha256Hex(token)}, ${address}, ${new Date(Date.now() + MAGIC_LINK_TTL_MS).toISOString()}::timestamptz)`);
    return { token };
  });
}

/**
 * Doesn't use the link, so the landing page can say whose account the confirm click opens (login-CSRF
 * guard). Null for an unknown, used or expired link.
 */
export async function peekMagicLink(token: string): Promise<string | null> {
  if (!token.startsWith("mlk_")) return null;
  return withCommandTx(async (tx) => {
    const row = await one<{ email: string }>(tx, sql`
      SELECT email FROM magic_link WHERE id = ${sha256Hex(token)} AND used_at IS NULL AND expires_at > now()`);
    return row?.email ?? null;
  });
}

/** Exactly once: the UPDATE … RETURNING is the claim. */
export async function consumeMagicLink(token: string, allowedDomains: string[]): Promise<Id | null> {
  if (!token.startsWith("mlk_")) return null;
  return withCommandTx(async (tx) => {
    const row = await one<{ email: string }>(tx, sql`
      UPDATE magic_link SET used_at = now()
      WHERE id = ${sha256Hex(token)} AND used_at IS NULL AND expires_at > now()
      RETURNING email`);
    return row ? admitByEmail(tx, { email: row.email, name: null, allowedDomains }) : null;
  });
}
