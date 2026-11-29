import { and, eq, isNull } from "drizzle-orm";
import { deriveToken, safeEqual } from "@/common/crypto";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { contacts } from "@/db/schema";
import { unsubscribeHeaders as oneClickHeaders } from "./layout";

/**
 * Unsubscribe tokens for the `List-Unsubscribe` header and the footer link.
 *
 * Built on `deriveToken`, whose docstring names this exact shape — a
 * deterministic, secret-derived token for a *replayable* opaque capability —
 * so the token inherits the house per-purpose key derivation and cannot be
 * cross-verified against any other signed construction in the app.
 *
 * Deliberately **not** expiring. Every other signed construction here binds a
 * timestamp to bound a replay window; unsubscribe is the one case where
 * replay is the desired behaviour — someone digging out a year-old email and
 * clicking "unsubscribe" must still be honoured, and a token that has quietly
 * expired turns a compliance control into a dead link. The capability granted
 * is exactly "stop mailing this contact", so replay costs nothing an attacker
 * could not achieve by simply asking us to stop.
 */

/** `<contactId>.<mac>` — opaque to the recipient, URL-safe. */
export function unsubscribeToken(contactId: string): string {
  return `${contactId}.${deriveToken(contactId, "unsubscribe")}`;
}

/** The contact id a token attests to, or null if it does not verify. */
export function verifyUnsubscribeToken(token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const contactId = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  return safeEqual(deriveToken(contactId, "unsubscribe"), mac) ? contactId : null;
}

export function unsubscribeUrl(contactId: string): string {
  return `${env().APP_ORIGIN}/api/unsubscribe?t=${encodeURIComponent(unsubscribeToken(contactId))}`;
}

/**
 * Headers that make an opt-out one click in Gmail/Apple Mail rather than a
 * hunt through the footer. `List-Unsubscribe` alone is the RFC 2369 baseline;
 * pairing it with `List-Unsubscribe-Post` is what the bulk-sender rules
 * actually require, and it obliges the URL to accept an *unauthenticated
 * POST* — mail providers fire it from their own infrastructure, never from
 * the recipient's browser session. See app/api/unsubscribe/route.ts.
 */
export function unsubscribeHeaders(contactId: string): Record<string, string> {
  return oneClickHeaders(unsubscribeUrl(contactId), { oneClick: true });
}

/** Idempotent: a second unsubscribe keeps the original timestamp. */
export async function unsubscribeContact(db: DbOrTx, contactId: string): Promise<void> {
  await db
    .update(contacts)
    .set({ emailUnsubscribedAt: new Date() })
    .where(and(eq(contacts.id, contactId), isNull(contacts.emailUnsubscribedAt)));
}
