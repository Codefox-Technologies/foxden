import { and, eq, inArray } from "drizzle-orm";
import {
  documentCompletedSchema,
  type DocumentCompleted,
  type FileRef,
} from "@codefox/shared/contracts/events.ts";
import { firstResponseDueAt } from "@/common/business-days";
import { normalizeEmail } from "@/common/normalize";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { contacts, dealPapers } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { dealForCorsacDocument, sowCandidateDeals } from "@/modules/deals/contacts";
import { counterpartyNames, recordClosingSigned } from "@/modules/deals/sow-signed";
import { allPaperKinds, closesDeal } from "@/modules/paper/kinds";
import { templatesOfKind } from "@/modules/paper/config";
import { recordPaper } from "@/modules/milestones/service";
import { paperLeftDraft } from "@/modules/paper/send";
import { getSettings } from "@/modules/settings/registry";
import { createTask } from "@/modules/tasks/service";
import { isColleague } from "./colleague";

/**
 * Corsac Sign → Fennec: "the SOW came back signed".
 *
 * The fact a CRM most needs and never had a channel for. Until this existed it
 * travelled by somebody saying it out loud, which meant the pipeline's most
 * important state change was the one the pipeline did not know about.
 *
 * The sealed PDF arrives as a **reference**, not as bytes: Fennec stores where
 * it lives and what it hashes to, and fetches it from Corsac — under Corsac's
 * own rules — only when a human actually opens it. See
 * `src/modules/documents/corsac-file.ts`.
 */

/**
 * Both endpoints that could ever feed this share one key namespace, and the
 * key is derived from the SIGNED body — never from a client header, which an
 * attacker who can replay a valid body could otherwise use to force a
 * duplicate or swallow a new event.
 */
export function corsacDocumentIdempotencyKey(payload: Record<string, unknown>): string | null {
  return typeof payload.id === "string" && payload.id ? `corsac:${payload.id}` : null;
}

export function parseCorsacDocument(payload: unknown): DocumentCompleted {
  return documentCompletedSchema.parse(payload);
}

/** What the activity carries, so the UI can offer the signed PDF. */
interface CorsacActivityPayload extends Record<string, unknown> {
  source: "corsac";
  corsacDocumentId: string;
  sourceUrl: string | null;
  verifyUrl: string | null;
  /** The sealed artifact, as a reference. Never bytes, never a capability. */
  sealed: FileRef | null;
}

/**
 * Record the signature against every contact who signed, on the deal the
 * document belongs to — the one Fennec drew it for, else the signer's open deal.
 *
 * Deliberately does **not** move the deal to won. A signature is evidence, and
 * the stage is a decision somebody at Codefox makes looking at that evidence —
 * a webhook that advanced the pipeline on its own would make an inbound event
 * from another product able to change this one's numbers.
 */
export async function processCorsacDocument(
  tx: DbOrTx,
  event: DocumentCompleted,
): Promise<{ matchedContacts: number; skipped?: string }> {
  // Paper Fennec prepared is found by its document id, not by who signed: the
  // two systems reconcile without a search (play 17, D-7). The stage stays
  // where it is — same one-way rule as below.
  const occurredAtPaper = new Date(event.completedAt);
  const [paper] = await tx
    .select()
    .from(dealPapers)
    .where(eq(dealPapers.corsacDocumentId, event.id))
    .limit(1);
  if (paper && paper.status !== "completed") {
    await tx
      .update(dealPapers)
      .set({ status: "completed", completedAt: occurredAtPaper, updatedAt: new Date() })
      .where(eq(dealPapers.id, paper.id));
    await paperLeftDraft(tx, paper, "completed", "webhook");
    // The milestone log: a document signed, at the signing time. A test document
    // is practice and proves nothing.
    if (!event.testMode) await recordPaper(tx, paper, "completed", { completedAt: occurredAtPaper });
  }
  // A test document is practice. Fennec's own record of its paper still says
  // what Corsac says (above), but nothing else happens: no "Signed" line on a
  // real contact, no stamp, no proposal (play 18, W-7). An older Corsac sends
  // no flag, which reads as not a test.
  if (event.testMode) return { matchedContacts: 0, skipped: "a test document" };

  // Play 18: Fennec's own closing document (a kind its pipeline marks as
  // closing the deal, DEAL-11) stamps its deal, even when the nightly sync
  // marked the paper completed first, which is why this does not sit inside
  // the branch above. Writing it twice is a no-op by construction.
  if (paper && (await closesDeal(tx, paper.dealId, paper.kind))) {
    await recordClosingSigned(tx, {
      dealId: paper.dealId,
      documentId: event.id,
      documentTitle: event.title,
      signedAt: occurredAtPaper,
      signers: await counterpartyNames(tx, event.signers),
    });
  } else if (!paper && event.templateId && (await isClosingTemplate(tx, event.templateId))) {
    await stampHandMadeClosing(tx, event);
  }

  const emails = [
    ...new Set(
      event.signers.map((s) => normalizeEmail(s.email)).filter((e): e is string => Boolean(e)),
    ),
  ];
  // Signed by nobody Fennec knows: Fennec's own paper has already recorded it
  // above; anything else is passed over with the reason where the delivery log
  // shows it, rather than "processed" with nothing written anywhere.
  const nobody = paper ? { matchedContacts: 0 } : { matchedContacts: 0, skipped: "signed by nobody Fennec knows" };
  if (emails.length === 0) return nobody;

  const matched = await tx
    .select()
    .from(contacts)
    .where(inArray(contacts.normalizedEmail, emails));
  if (matched.length === 0) return nobody;

  const occurredAt = new Date(event.completedAt);
  const participants = event.signers.map((s) => s.name || s.email);

  for (const contact of matched) {
    // By document first: Fennec's own paper lands on the deal it was drawn for,
    // the same record its "opened" line went to (play 15).
    const deal = await dealForCorsacDocument(tx, event.id, contact.id);

    const payload: CorsacActivityPayload = {
      source: "corsac",
      corsacDocumentId: event.id,
      sourceUrl: event.sourceUrl,
      verifyUrl: event.verifyUrl,
      sealed: event.sealed,
    };

    await recordActivity(tx, {
      // `system`, not `note`: nobody at Codefox authored this. It is something
      // that happened to the record.
      kind: "system",
      subjectType: deal ? "deal" : "contact",
      subjectId: deal ? deal.id : contact.id,
      contactId: contact.id,
      dealId: deal?.id ?? null,
      title: `Signed — ${event.title}`,
      body: renderCorsacBody(event),
      participants,
      occurredAt,
      payload,
    });
  }

  return { matchedContacts: matched.length };
}

/** The human-readable body on the activity. Links only — no bytes, no tokens. */
export function renderCorsacBody(event: DocumentCompleted): string {
  const lines = [
    `${event.title} was signed by ${event.signers.length} ${
      event.signers.length === 1 ? "party" : "parties"
    }.`,
    "",
    ...event.signers.map((s) => `- ${s.name || s.email} (${s.email}), ${s.signedAt}`),
  ];
  if (event.verifyUrl) lines.push("", `Verify: ${event.verifyUrl}`);
  return lines.join("\n");
}

/**
 * Is this one of our closing templates? Recognised by the template it was made
 * from, never by its title, which a person typed: the template of any kind a
 * pipeline marks as closing the deal (its own, else a brand's paper_templates
 * row for that kind), and any template Fennec has ever drawn such a kind from:
 * a template replaced does not stop the documents already made from it
 * closing. A template a kind that closes nothing uses today is that kind's,
 * whatever an old misconfiguration once drew.
 */
async function isClosingTemplate(tx: DbOrTx, templateId: string): Promise<boolean> {
  const configured = (await getSettings(tx)).paperTemplates;
  const kinds = await allPaperKinds(tx);
  const templatesOf = (closes: boolean) =>
    kinds.filter((k) => k.closesDeal === closes).flatMap((k) => [...(k.templateId ? [k.templateId] : []), ...templatesOfKind(configured, k.key)]);
  if (templatesOf(true).includes(templateId)) return true;
  if (templatesOf(false).includes(templateId)) return false;
  const closing = kinds.filter((k) => k.closesDeal).map((k) => k.key);
  if (closing.length === 0) return false;
  const [drawn] = await tx
    .select({ id: dealPapers.id })
    .from(dealPapers)
    .where(and(inArray(dealPapers.kind, closing), eq(dealPapers.templateId, templateId)))
    .limit(1);
  return Boolean(drawn);
}

/**
 * A closing document somebody made from our template by hand in Corsac, rather than with
 * Fennec's Prepare. No paper row says which deal it is for, so the signers say:
 * the client's people (never ours), and every deal of theirs it could close —
 * the open ones, and any won by hand before an SOW was heard of. One deal —
 * stamp it, and the rest of the play follows. More than one — guessing which
 * deal a signed contract closes is the one wrong answer here that costs money,
 * so nothing is stamped and a person is asked. None — the signature is still
 * recorded below, on the contact.
 */
async function stampHandMadeClosing(tx: DbOrTx, event: DocumentCompleted): Promise<void> {
  const theirs: string[] = [];
  for (const signer of event.signers) {
    const email = normalizeEmail(signer.email);
    if (email && !(await isColleague(tx, email))) theirs.push(email);
  }
  if (theirs.length === 0) return;
  const people = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(inArray(contacts.normalizedEmail, theirs));
  const open = await sowCandidateDeals(tx, people.map((p) => p.id));
  const signedAt = new Date(event.completedAt);
  if (open.length === 1) {
    await recordClosingSigned(tx, {
      dealId: open[0]!.id,
      documentId: event.id,
      documentTitle: event.title,
      signedAt,
      signers: await counterpartyNames(tx, event.signers),
    });
    return;
  }
  if (open.length < 2) return;
  const owners = new Set(open.map((d) => d.ownerId));
  const origin = env().APP_ORIGIN.replace(/\/$/, "");
  await createTask(tx, {
    title: `A closing document came back signed and could close any of ${open.length} opportunities: say which`,
    body: [
      `${event.title} was signed in Corsac (${event.id}), and its signers are on more than one open opportunity:`,
      ...open.map((d) => `- ${d.title}: ${origin}/deals/${d.id}`),
      "",
      "Nothing was proposed. Win the right one by hand; its kickoff follows.",
    ].join("\n"),
    contactId: people[0]?.id ?? null,
    // The one owner they all share, if there is one; the shared queue if not.
    ownerId: owners.size === 1 ? [...owners][0]! : null,
    dueAt: firstResponseDueAt(new Date()),
  });
}
