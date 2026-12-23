import { and, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { playgroundOn, refuseOnPlayground } from "@/lib/playground";

/**
 * A plaintext bearer token: holding a live link is the entitlement, with no sign-in. View only: it never mints
 * a signing token. Whether it is live (the expiry) is decided by `isLinkLive` in `@codefox/shared/access`,
 * never here.
 */

export interface DocumentLink {
  token: string;
  /** Epoch ms, or null for never. */
  expiresAt: number | null;
}

function toLink(row: { linkToken: string | null; linkExpiresAt: Date | null }): DocumentLink | null {
  if (!row.linkToken) return null;
  return { token: row.linkToken, expiresAt: row.linkExpiresAt?.getTime() ?? null };
}

/** Always writes a fresh token, so calling it again kills the old URL. `expiresAt` null means never. */
export async function createDocumentLink(
  dbx: DbOrTx,
  documentId: string,
  expiresAt: Date | null = null,
): Promise<DocumentLink> {
  // Off on the playground, where it would be free hosting for whatever was uploaded.
  refuseOnPlayground("Sharing a document by link");
  const token = newToken();
  await dbx
    .update(documents)
    .set({ linkToken: token, linkExpiresAt: expiresAt })
    .where(eq(documents.id, documentId));
  return { token, expiresAt: expiresAt?.getTime() ?? null };
}

/** Leaves the token in place. Does nothing if there is no live link. */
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

/** The URL answers 404 from now on. Idempotent. */
export async function revokeDocumentLink(dbx: DbOrTx, documentId: string): Promise<void> {
  await dbx
    .update(documents)
    .set({ linkToken: null, linkExpiresAt: null })
    .where(eq(documents.id, documentId));
}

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

/** Only finds the row: the caller must then check the expiry with `isLinkLive`. */
export async function resolveDocumentLink(dbx: DbOrTx, token: string) {
  // Not even one minted before the mode was on.
  if (playgroundOn()) return null;
  const [row] = await dbx.select().from(documents).where(eq(documents.linkToken, token)).limit(1);
  return row ?? null;
}

/**
 * The view page and its byte route share one bucket, checked before resolving the token, so a grinder never
 * reaches the database.
 */
export function linkRateLimited(ip: string | undefined): boolean {
  return !rateLimit("link-ip", ip ?? "unknown", { max: 30, windowMs: 60_000 });
}
