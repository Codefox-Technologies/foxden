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
 * Corsac's PUBLIC webhooks → Fennec (play 15, "they opened it").
 *
 * A different channel from `corsac-document.ts`, and deliberately a different
 * route. That one is the suite rail: `document.completed` only, on the shared
 * contract, signed with the pair secret. This one is Corsac's public webhook
 * system — nine events, a flat body, signed with a secret Corsac mints per
 * endpoint — and it acts on two of them: `recipient.viewed`, the instant a
 * signer first opens a document, while it is still on their screen; and
 * `recipient.signed`, each signature as it lands, which is how a deal hears
 * that the client has signed and the document is waiting on us (FNC-116).
 *
 * Corsac signs `X-Corsac-Signature: sha256=<hex HMAC of the raw body>` with the
 * endpoint's `whsec_…` secret, the whole string being the key. Same arithmetic
 * as the suite rail, different header.
 */
export const CORSAC_ACTIVITY_SIGNATURE_HEADER = "x-corsac-signature";

/** The events Fennec acts on. Anything else the endpoint hears is stored and skipped. */
const ACTED_ON = ["recipient.viewed", "recipient.signed"] as const;

/**
 * The body Corsac sends for either — `emitWebhookEvent` in
 * products/corsac/lib/webhooks/emit.ts plus the `{ recipientId, name, email }`
 * that `markViewed` and `completeCeremony` both add. Flat, not an envelope.
 * `test_mode` is present only on a test document.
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
 * The idempotency key, from the SIGNED body.
 *
 * `X-Corsac-Delivery` is minted fresh on every attempt, so it cannot be the
 * key, and it sits outside the signature anyway. A view is keyed on the
 * document and the recipient, which is exactly Corsac's own promise — it emits
 * one view per recipient for the life of the document — so a retry, a replay
 * of a captured body and a hand-crafted second "view" all land on one row.
 *
 * A signature keeps the generic form, `corsac-recipient.signed:<doc>:<rcp>` —
 * one per signer, which is again Corsac's own promise — and must: the pop-up's
 * "still unsigned?" check (`documentSettled`, document-views/push.ts) looks for
 * exactly that row.
 *
 * Any other event somebody subscribed the endpoint to is stored under its own
 * key and skipped by the worker, rather than refused: a 4xx here would make
 * Corsac retry it for four hours and then page its operator over an event
 * Fennec was never going to act on.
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

/** What the worker did with a delivery: acted on it, or passed with a reason. */
type ActivityOutcome = { skipped: string } | { processed: true; activityId: string };

/**
 * What a view's or a signature's timeline line carries, so it can be found,
 * measured and re-checked. `event` is what keeps them apart: everything that
 * reads views (`isViewRow`) filters on `recipient.viewed`.
 */
interface CorsacRecipientPayload extends Record<string, unknown> {
  source: "corsac";
  event: CorsacRecipientEvent["event"];
  corsacDocumentId: string;
  corsacRecipientId: string;
  /** The document's title as Corsac sent it — the pop-up names it on its own. */
  documentTitle: string;
  /** Set when the document is paper Fennec drew for this deal (play 17). */
  paperId: string | null;
  paperKind: string | null;
}

/**
 * Worker entry for a stored `corsac_activity` delivery.
 *
 * Only a view or a signature of a real document goes any further. A test
 * document is not a sales event and must never ring anybody or say anything on
 * a deal — it is dropped here, before a contact is even looked for.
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
 * Anything Corsac says about a document that is paper Fennec drew, still a
 * draft or out for signature here, has the worker read it again from Corsac
 * (Bastian: "it's reporting 0 NDAs sent this week but I have sent 1").
 * A rep can press Send inside Corsac, and until now Fennec heard of it from
 * the 03:30 sync at best: `document.sent` (once subscribed), or a view or a
 * signature, which only a sent document can have, now records it sent, or
 * signed, at Corsac's own times (`syncPaper`). Keyed on the event, as Corsac
 * emits it, so a redelivery asks once. Returns what the paper is, if it is one.
 */
async function queuePaperSync(tx: DbOrTx, payload: Record<string, unknown>): Promise<string | null> {
  // A test document is practice: the 03:30 sync still reads it, nothing here does.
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
 * Who opened or signed what, on which deal — and a line on the timeline if, and
 * only if, the answer is somebody Fennec knows.
 *
 * A registered webhook hears the WHOLE Corsac instance: every document anybody
 * sends, not just the NDAs and SOWs Fennec drew. So nothing here is allowed to
 * guess, and every full stop is a real one:
 *
 *  - **A colleague is nobody.** Our own signatory opening the NDA to countersign
 *    it is not a buyer reading it, and our own signature is not news; a Codefox
 *    address, or a Fennec user's, stops.
 *  - **No contact, no line.** The address is the identity — play 19's rule. A
 *    view nobody can be matched to leaves no orphan activity on nobody.
 *  - **The document picks the deal, where it can.** Paper Fennec drew lands on
 *    the deal it was drawn for; only a hand-made document falls back to the
 *    viewer's open deal. See `dealForCorsacDocument`.
 *  - **No deal, a line on the contact.** Evidence still, and nobody to ring.
 *  - **Only a view rings, or mails.** The pop-up is for a document that is still
 *    unsigned; a signature is a line on the timeline and nothing more.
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
  // The name Corsac holds, unless it is really an address — a signer added
  // with no name reads as their email, and that must never become the name a
  // lock screen shows. The contact's own name stands in.
  const sent = event.name?.trim() ?? "";
  const who =
    (sent && !sent.includes("@") ? sent : "") ||
    [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim() ||
    "A signer";
  // The title as Corsac sent it — the name a rep will recognise in the inbox.
  const line = `${who} ${signed ? "signed" : "opened"} ${event.title}`;
  // Bastian, (Q4): the client has signed and we have not — worth saying
  // on the deal. Only Fennec's own paper can be asked; see `awaitingOurSignature`.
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
    // `system`, as the completion line is: nobody at Codefox authored this.
    kind: "system",
    subjectType: deal ? "deal" : "contact",
    subjectId: deal ? deal.id : contact.id,
    contactId: contact.id,
    dealId: deal?.id ?? null,
    title: waiting ? `${line}. Waiting for our countersignature.` : line,
    participants: [who],
    // When they opened or signed it, not when the delivery arrived: a retried
    // delivery must not make an old view look fresh.
    occurredAt: new Date(event.timestamp),
    payload,
  });
  // Only a view on a deal can ring or mail anybody; one on a bare contact is evidence.
  if (deal && !signed && opts.ring) {
    const view = { activityId, documentId: event.documentId, recipientId: event.recipientId, dealOpen: deal.open };
    await queueViewPush(tx, view);
    await queueViewEmail(tx, { ...view, paperKind: deal.paperKind });
  }
  return { processed: true, activityId };
}

/**
 * Is one of our signers still to sign? Asked of Corsac itself, and only for
 * Fennec's own paper — the one kind of document its API key can read.
 *
 * Nothing in the event can answer it. Corsac emits the LAST signer's
 * `recipient.signed` before `document.completed`, so when we signed first the
 * client's signature arrives looking exactly like one still waiting on us; a
 * document made by hand therefore gets no suffix at all. The live document is
 * the proof: still pending, with a colleague among its signers who has not
 * signed. A Corsac that does not answer (or an instance with no key, which
 * answers `not_configured` without a request) costs the suffix, never the line.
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
 * The contact behind the address — or, for Fennec's own paper, the counterparty
 * the document was drawn for, when this is that recipient AND still the address
 * Fennec bound them to. That covers a contact whose address changed in Fennec
 * after the paper went out.
 *
 * The address check is what keeps it honest. Corsac lets a sent, unopened signer
 * be edited in place — same recipient id, new person — so a buyer who forwards
 * the NDA to their counsel keeps our recipient id and changes who it is. That
 * view is counsel's, and must not be filed under the buyer.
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


/** Is this signer's first open of the document already a line on a timeline? */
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

/** A signer's first open, as Corsac's own record of the document tells it: the view webhook's body, rebuilt. */
export function viewEventsOf(doc: CorsacDocument): CorsacRecipientEvent[] {
  if (doc.testMode) return [];
  return doc.recipients.flatMap((r) =>
    r.role === "signer" && typeof r.viewedAt === "string" && !Number.isNaN(Date.parse(r.viewedAt))
      ? [{ event: "recipient.viewed" as const, timestamp: new Date(r.viewedAt).toISOString(), documentId: doc.id, title: doc.title, recipientId: r.id, name: r.name, email: r.email }]
      : [],
  );
}

/**
 * The catch-up for opens the webhook never delivered (Fennec was down, or the endpoint was subscribed later): the
 * sync reads the document anyway, and every signer's first open it finds that is not on the timeline yet is
 * recorded at Corsac's own time. Never rings or mails, since the moment has passed.
 */
export async function recordMissedViews(tx: DbOrTx, doc: CorsacDocument): Promise<void> {
  for (const event of viewEventsOf(doc)) await recordCorsacEvent(tx, event, { ring: false });
}
