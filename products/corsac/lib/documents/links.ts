import { and, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { playgroundOn, refuseOnPlayground } from "@/lib/playground";

/**
 * Link sharing (migration 0019) — the write and read sides of a document's
 * "anyone with the link can view" capability.
 *
 * A link is a plaintext bearer token stored on the document, the same posture
 * as `verification_token`: holding a live link IS the entitlement, no sign-in.
 * Unlike verification it is revocable (drop the token) and may expire. It is
 * VIEW only — it never mints a signing token — and it is orthogonal to both the
 * visibility ladder and per-person shares (0018).
 *
 * Liveness (the expiry test) is NOT decided here — it lives in `isLinkLive`
 * from `@codefox/shared/access`, so the one rule is shared with Arctic and with
 * the point-of-read guards rather than re-derived per call site.
 */

export interface DocumentLink {
  token: string;
  /** Epoch ms, or null for "never expires". */
  expiresAt: number | null;
}

function toLink(row: { linkToken: string | null; linkExpiresAt: Date | null }): DocumentLink | null {
  if (!row.linkToken) return null;
  return { token: row.linkToken, expiresAt: row.linkExpiresAt?.getTime() ?? null };
}

/**
 * Mint (or replace) a document's live link and return it. Always writes a fresh
 * token, so calling it on a document that already has a link ROTATES it — the
 * old URL dies. The optional `expiresAt` sets the deadline; null means never.
 */
export async function createDocumentLink(
  dbx: DbOrTx,
  documentId: string,
  expiresAt: Date | null = null,
): Promise<DocumentLink> {
  // A view link shows a member's PDF to anyone who has the URL: on the
  // playground that is free hosting for whatever was uploaded, so it is off.
  refuseOnPlayground("Sharing a document by link");
  const token = newToken();
  await dbx
    .update(documents)
    .set({ linkToken: token, linkExpiresAt: expiresAt })
    .where(eq(documents.id, documentId));
  return { token, expiresAt: expiresAt?.getTime() ?? null };
}

/** Set (or clear) the expiry on the existing link, leaving the token in place.
 *  A no-op if the document has no live link. */
export async function setDocumentLinkExpiry(
  dbx: DbOrTx,
  documentId: string,
  expiresAt: Date | null,
): Promise<void> {
  await dbx
    .update(documents)
    .set({ linkExpiresAt: expiresAt })
    .where(and(eq(documents.id, documentId), isNotNull(documents.linkToken)));
}

/** Revoke the link entirely — the URL 404s from now on. Idempotent. */
export async function revokeDocumentLink(dbx: DbOrTx, documentId: string): Promise<void> {
  await dbx
    .update(documents)
    .set({ linkToken: null, linkExpiresAt: null })
    .where(eq(documents.id, documentId));
}

/** The document's current link, or null if none — for the manage panel. */
export async function getDocumentLink(
  dbx: DbOrTx,
  documentId: string,
): Promise<DocumentLink | null> {
  const [row] = await dbx
    .select({ linkToken: documents.linkToken, linkExpiresAt: documents.linkExpiresAt })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  return row ? toLink(row) : null;
}

/**
 * Resolve a public link token to its document. The token IS the lookup key, so
 * a miss is a 404 by definition. Liveness (expiry) is the CALLER's second step
 * via `isLinkLive` — this only finds the row.
 */
export async function resolveDocumentLink(dbx: DbOrTx, token: string) {
  // The playground serves no view link, even one minted before the mode was on.
  if (playgroundOn()) return null;
  const [row] = await dbx.select().from(documents).where(eq(documents.linkToken, token)).limit(1);
  return row ?? null;
}

/**
 * One per-IP budget across the whole public link surface — the view page and
 * its byte route share the bucket, checked BEFORE resolving the token so a
 * grinder never reaches the database. Mirrors `vtokenRateLimited` (spec §11).
 */
export function linkRateLimited(ip: string | undefined): boolean {
  return !rateLimit("link-ip", ip ?? "unknown", { max: 30, windowMs: 60_000 });
}
