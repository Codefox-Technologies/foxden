import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, dealPapers } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { recordActivity } from "@/modules/activities/service";
import { dealForCorsacDocument } from "@/modules/deals/contacts";
import { type CorsacDocument, getDocument } from "@/modules/integrations/corsac/client";
import { isColleague } from "./colleague";
import { queueViewEmail, queueViewPush } from "@/modules/document-views/push";

/**
 * Corsac's public webhooks, not the suite's own `document.completed` (`corsac-document.ts`): a flat body,
 * signed `X-Corsac-Signature: sha256=<hex HMAC of the raw body>` with the endpoint's `whsec_…` secret, the
 * whole string being the key. Acts on `recipient.viewed` and `recipient.signed` only.
 */
export const CORSAC_ACTIVITY_SIGNATURE_HEADER = "x-corsac-signature";

/** Anything else is stored and skipped. */
const ACTED_ON = ["recipient.viewed", "recipient.signed"] as const;

/**
 * Flat, not an envelope: `emitWebhookEvent` in products/corsac/lib/webhooks/emit.ts plus `{ recipientId,
 * name, email }`. `test_mode` is present only on a test document.
 */
export const corsacRecipientEventSchema = z.object({
  event: z.enum(ACTED_ON),
  timestamp: z.string().datetime({ offset: true }),
  documentId: z.string().min(1),
  title: z.string(),
  recipientId: z.string().min(1),
  name: z.string().nullish(),
  email: z.string().nullish(),
  test_mode: z.boolean().optional(),
});
type CorsacRecipientEvent = z.infer<typeof corsacRecipientEventSchema>;

/**
 * From the signed body: `X-Corsac-Delivery` is new on every attempt and outside the signature. A view is
 * keyed on the document and the recipient, since Corsac emits one for the life of the document. A
 * signature must keep the form `corsac-recipient.signed:<doc>:<rcp>`, which `documentSettled`
 * (document-views/push.ts) looks for. Any other event is stored under its own key and skipped, not
 * refused: a 4xx would make Corsac retry it for hours.
 */
export function corsacActivityIdempotencyKey(payload: Record<string, unknown>): string | null {
  const event = typeof payload.event === "string" ? payload.event : "";
  const documentId = typeof payload.documentId === "string" ? payload.documentId : "";
  if (!event || !documentId) return null;
  const recipientId =
    typeof payload.recipientId === "string" && payload.recipientId ? payload.recipientId : null;
  if (event === "recipient.viewed") {
    return recipientId ? `corsac-view:${documentId}:${recipientId}` : null;
  }
  return `corsac-${event}:${documentId}:${recipientId ?? "document"}`;
}

type ActivityOutcome = { skipped: string } | { processed: true; activityId: string };

/**
 * `event` keeps views and signatures apart: everything that reads views (`isViewRow`) filters on
 * `recipient.viewed`.
 */
interface CorsacRecipientPayload extends Record<string, unknown> {
  source: "corsac";
  event: CorsacRecipientEvent["event"];
  corsacDocumentId: string;
  corsacRecipientId: string;
  /** As Corsac sent it. */
  documentTitle: string;
  /** Set when the document is paper Fennec drew for this deal. */
  paperId: string | null;
  paperKind: string | null;
}

/**
 * A test document is dropped here, before a contact is looked for: it must never ring anybody or say
 * anything on a deal.
 */
export async function processCorsacActivity(
  tx: DbOrTx,
  payload: Record<string, unknown>,
): Promise<ActivityOutcome> {
  const paper = await queuePaperSync(tx, payload);
  if (!(ACTED_ON as readonly unknown[]).includes(payload.event)) {
    return { skipped: paper ? `${String(payload.event)}: Fennec's ${paper} is read again from Corsac` : `not a view or a signature (${String(payload.event)})` };
  }
  const event = corsacRecipientEventSchema.parse(payload);
  if (event.test_mode) return { skipped: "test document" };
  return recordCorsacEvent(tx, event);
}

/**
 * Any event about paper Fennec drew that is still a draft or out has the worker read it again from Corsac,
 * so a Send pressed inside Corsac is recorded at Corsac's own times. Keyed on the event, so a redelivery
 * asks once. Returns what the paper is, if it is one.
 */
async function queuePaperSync(tx: DbOrTx, payload: Record<string, unknown>): Promise<string | null> {
  // The nightly sync still reads a test document; nothing here does.
  if (payload.test_mode === true || typeof payload.documentId !== "string" || !payload.documentId) return null;
  const [paper] = await tx
    .select({ id: dealPapers.id, kind: dealPapers.kind })
    .from(dealPapers)
    .where(and(eq(dealPapers.corsacDocumentId, payload.documentId), inArray(dealPapers.status, ["draft", "sent"])))
    .limit(1);
  if (!paper) return null;
  const recipient = typeof payload.recipientId === "string" ? payload.recipientId : "";
  await enqueueJob(tx, "paper.sync", { paperId: paper.id }, { idempotencyKey: `paper-sync:${paper.id}:${String(payload.event)}:${recipient}` });
  return paper.kind.toUpperCase();
}

/**
 * The webhook hears every document in the Corsac instance, so nothing here may guess. A colleague's view
 * or signature is dropped. No matching contact, no line. Paper Fennec drew lands on its own deal; only a
 * hand-made document falls back to the person's open deal (`dealForCorsacDocument`), and with no deal the
 * line is on the contact. Only a view rings or mails.
 */
async function recordCorsacEvent(
  tx: DbOrTx,
  event: CorsacRecipientEvent,
  opts: { ring: boolean } = { ring: true },
): Promise<ActivityOutcome> {
  const signed = event.event === "recipient.signed";
  // One line per signer's first open, whichever of the webhook and the sync's catch-up gets here first.
  if (!signed && (await viewRecorded(tx, event.documentId, event.recipientId))) return { skipped: "already on the timeline" };
  const email = normalizeEmail(event.email ?? "");
  if (email && (await isColleague(tx, email))) {
    return { skipped: signed ? "a colleague signed it" : "a colleague opened it" };
  }

  const contact = await viewerContact(tx, event, email);
  if (!contact) return { skipped: "no contact with this address" };

  const deal = await dealForCorsacDocument(tx, event.documentId, contact.id);
  // A signer added with no name reads as their email, which must never become the name a lock screen shows:
  // the contact's own name stands in.
  const sent = event.name?.trim() ?? "";
  const who =
    (sent && !sent.includes("@") ? sent : "") ||
    [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim() ||
    "A signer";
  // The title as Corsac sent it, which a rep will recognise.
  const line = `${who} ${signed ? "signed" : "opened"} ${event.title}`;
  // The client has signed and we have not. Only Fennec's own paper can be asked; see `awaitingOurSignature`.
  const waiting = signed && deal?.paperId ? await awaitingOurSignature(tx, event.documentId) : false;

  const payload: CorsacRecipientPayload = {
    source: "corsac",
    event: event.event,
    corsacDocumentId: event.documentId,
    corsacRecipientId: event.recipientId,
    documentTitle: event.title,
    paperId: deal?.paperId ?? null,
    paperKind: deal?.paperKind ?? null,
  };
  const activityId = await recordActivity(tx, {
    // `system`, as the completion line is: nobody here authored this.
    kind: "system",
    subjectType: deal ? "deal" : "contact",
    subjectId: deal ? deal.id : contact.id,
    contactId: contact.id,
    dealId: deal?.id ?? null,
    title: waiting ? `${line}. Waiting for our countersignature.` : line,
    participants: [who],
    // When they opened or signed it, not when the delivery arrived: a retry must not make an old view look
    // fresh.
    occurredAt: new Date(event.timestamp),
    payload,
  });
  // Only a view on a deal can ring or mail anybody.
  if (deal && !signed && opts.ring) {
    const view = { activityId, documentId: event.documentId, recipientId: event.recipientId, dealOpen: deal.open };
    await queueViewPush(tx, view);
    await queueViewEmail(tx, { ...view, paperKind: deal.paperKind });
  }
  return { processed: true, activityId };
}

/**
 * Asked of Corsac, and only for Fennec's own paper, the one kind its API key can read. The event cannot
 * say: Corsac emits the last signer's `recipient.signed` before `document.completed`, so a finished
 * document looks like one still waiting on us. No answer costs the suffix, never the line.
 */
async function awaitingOurSignature(tx: DbOrTx, documentId: string): Promise<boolean> {
  const live = await getDocument(documentId);
  if (!live.ok || live.value.status !== "pending") return false;
  for (const r of live.value.recipients) {
    if (r.role !== "signer" || r.completedAt) continue;
    const email = normalizeEmail(r.email);
    if (email && (await isColleague(tx, email))) return true;
  }
  return false;
}

/**
 * For Fennec's own paper, the counterparty it was drawn for, when this is that recipient and still the
 * address Fennec bound. The address check matters: Corsac lets an unopened signer be edited in place with
 * the same recipient id, and another person's view must not be filed under the buyer.
 */
async function viewerContact(
  tx: DbOrTx,
  view: CorsacRecipientEvent,
  email: string | null,
): Promise<{ id: string; firstName: string; lastName: string } | undefined> {
  const columns = { id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName };
  if (!email) return undefined;
  const [byEmail] = await tx.select(columns).from(contacts).where(eq(contacts.normalizedEmail, email)).limit(1);
  if (byEmail) return byEmail;
  const [counterparty] = await tx
    .select({ ...columns, request: dealPapers.request })
    .from(dealPapers)
    .innerJoin(contacts, eq(contacts.id, dealPapers.contactId))
    .where(
      and(
        eq(dealPapers.corsacDocumentId, view.documentId),
        eq(dealPapers.counterpartyRecipientId, view.recipientId),
      ),
    )
    .limit(1);
  const bound = counterparty?.request?.body.bindings.find(
    (b) => b.roleName === counterparty.request?.counterpartyRole,
  );
  if (!counterparty || normalizeEmail(bound?.email ?? "") !== email) return undefined;
  return { id: counterparty.id, firstName: counterparty.firstName, lastName: counterparty.lastName };
}


async function viewRecorded(tx: DbOrTx, documentId: string, recipientId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.kind, "system"),
        sql`${activities.payload}->>'source' = 'corsac'`,
        sql`${activities.payload}->>'event' = 'recipient.viewed'`,
        sql`${activities.payload}->>'corsacDocumentId' = ${documentId}`,
        sql`${activities.payload}->>'corsacRecipientId' = ${recipientId}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export function viewEventsOf(doc: CorsacDocument): CorsacRecipientEvent[] {
  if (doc.testMode) return [];
  return doc.recipients.flatMap((r) =>
    r.role === "signer" && typeof r.viewedAt === "string" && !Number.isNaN(Date.parse(r.viewedAt))
      ? [{ event: "recipient.viewed" as const, timestamp: new Date(r.viewedAt).toISOString(), documentId: doc.id, title: doc.title, recipientId: r.id, name: r.name, email: r.email }]
      : [],
  );
}

/**
 * Opens the webhook never delivered, recorded at Corsac's own time from the document the sync reads
 * anyway. Never rings or mails: the moment has passed.
 */
export async function recordMissedViews(tx: DbOrTx, doc: CorsacDocument): Promise<void> {
  for (const event of viewEventsOf(doc)) await recordCorsacEvent(tx, event, { ring: false });
}
