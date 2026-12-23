import {
  allowOutsider,
  denyOutsider,
  parseOutsiderDeliveryRequest,
  type OutsiderDeliveryAnswer,
  type OutsiderDeliveryRequest,
} from "@codefox/shared/contracts/outsider-delivery.ts";
import { and, desc, eq } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { contacts, dealPapers } from "@/db/schema";
import { signingUrl } from "@/modules/integrations/corsac/client";
import { decideDocumentView } from "./document-delivery";

/**
 * Fennec decides, not Library. The signing link is handed over only when every one of these holds: the
 * request parses; a code proved the reader's address in the room; that address is the paper's signatory's
 * (the contact it was bound to when prepared); the paper is out for signature; and Corsac hands over the
 * link. Anything else is a deny. The link is fetched when asked for and never stored.
 */

/** Library uses the link at once, so this only bounds a slow redirect. */
const SIGNING_LINK_VOUCHED_MS = 10 * 60_000;

export async function decideOutsiderDelivery(db: DbOrTx, raw: unknown, now = new Date()): Promise<OutsiderDeliveryAnswer> {
  const parsed = parseOutsiderDeliveryRequest(raw);
  if (!parsed.ok) return parsed.answer;
  return parsed.request.purpose === "view" ? decideDocumentView(db, parsed.request, now) : decideSigningLink(db, parsed.request, now);
}

async function decideSigningLink(db: DbOrTx, request: OutsiderDeliveryRequest, now: Date): Promise<OutsiderDeliveryAnswer> {
  const { item, outsider } = request;
  // The contract pairs each purpose with its own items, so a signing request always names the deal's paper.
  if (item.type !== "deal-document") return denyOutsider("unreadable");
  const [paper] = await db
    .select({ status: dealPapers.status, contactId: dealPapers.contactId, recipientId: dealPapers.counterpartyRecipientId })
    .from(dealPapers)
    .where(and(eq(dealPapers.dealId, item.dealId), eq(dealPapers.kind, item.kind)))
    .orderBy(desc(dealPapers.createdAt))
    .limit(1);
  if (!paper) return denyOutsider("not_found");
  if (!outsider.verified) return denyOutsider("unverified");
  const [signatory] = paper.contactId
    ? await db.select({ email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, paper.contactId)).limit(1)
    : [];
  const reader = normalizeEmail(outsider.email);
  if (!signatory?.email || !reader || normalizeEmail(signatory.email) !== reader) return denyOutsider("not_signatory");
  if (paper.status !== "sent" || !paper.recipientId) return denyOutsider("not_out_for_signature");
  if (!features.corsacPaper()) return denyOutsider("not_configured");
  const link = await signingUrl(paper.recipientId);
  if (!link.ok) return denyOutsider(link.reason === "conflict" ? "not_out_for_signature" : "unavailable");
  return allowOutsider({ url: link.value, expiresAt: new Date(now.getTime() + SIGNING_LINK_VOUCHED_MS) });
}
