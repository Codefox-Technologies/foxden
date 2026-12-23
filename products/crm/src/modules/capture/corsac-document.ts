import { and, eq, inArray, ne } from "drizzle-orm";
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
import { paperEnded, paperLeftDraft } from "@/modules/paper/send";
import { getSettings } from "@/modules/settings/registry";
import { createTask } from "@/modules/tasks/service";
import { isColleague } from "./colleague";

/**
 * The sealed PDF arrives as a reference, never as bytes: it is fetched from Corsac, under Corsac's rules,
 * when a person opens it (`modules/documents/corsac-file.ts`).
 */

/**
 * From the signed body, never from a client header, which somebody replaying a valid body could use to
 * force a duplicate or swallow a new event.
 */
export function corsacDocumentIdempotencyKey(payload: Record<string, unknown>): string | null {
  return typeof payload.id === "string" && payload.id ? `corsac:${payload.id}` : null;
}

export function parseCorsacDocument(payload: unknown): DocumentCompleted {
  return documentCompletedSchema.parse(payload);
}

interface CorsacActivityPayload extends Record<string, unknown> {
  source: "corsac";
  corsacDocumentId: string;
  sourceUrl: string | null;
  verifyUrl: string | null;
  /** A reference. Never bytes, never a capability. */
  sealed: FileRef | null;
}

/**
 * On the deal the document was drawn for, else the signer's open deal. Must not move the deal to won: the
 * stage is a person's decision, and an event from another product must not change the pipeline's numbers.
 */
export async function processCorsacDocument(
  tx: DbOrTx,
  event: DocumentCompleted,
): Promise<{ matchedContacts: number; skipped?: string }> {
  // Paper Fennec prepared is found by its document id, not by who signed. The stage stays where it is.
  const occurredAtPaper = new Date(event.completedAt);
  const [paper] = await tx
    .select()
    .from(dealPapers)
    .where(eq(dealPapers.corsacDocumentId, event.id))
    .limit(1);
  if (paper && paper.status !== "completed") {
    const [moved] = await tx
      .update(dealPapers)
      .set({ status: "completed", completedAt: occurredAtPaper, updatedAt: new Date() })
      .where(and(eq(dealPapers.id, paper.id), ne(dealPapers.status, "completed")))
      .returning({ id: dealPapers.id });
    await paperLeftDraft(tx, paper, "completed", "webhook");
    if (moved && !event.testMode) await paperEnded(tx, paper, "completed");
    // At the signing time. A test document proves nothing.
    if (!event.testMode) await recordPaper(tx, paper, "completed", { completedAt: occurredAtPaper });
  }
  // Fennec's own record of its paper is still updated above, but a test document leaves no line on a
  // contact, no stamp and no proposal. An older Corsac sends no flag, which reads as not a test.
  if (event.testMode) return { matchedContacts: 0, skipped: "a test document" };

  // Stamps the deal even when the nightly sync marked the paper completed first, which is why this is
  // outside the branch above. Writing it twice is a no-op.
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
  // Signed by nobody Fennec knows: passed over with the reason, so the delivery log shows it.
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
    // Fennec's own paper lands on the deal it was drawn for, the same record its "opened" line went to.
    const deal = await dealForCorsacDocument(tx, event.id, contact.id);

    const payload: CorsacActivityPayload = {
      source: "corsac",
      corsacDocumentId: event.id,
      sourceUrl: event.sourceUrl,
      verifyUrl: event.verifyUrl,
      sealed: event.sealed,
    };

    await recordActivity(tx, {
      // `system`, not `note`: nobody here authored this.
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

/** Links only: no bytes, no tokens. */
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
 * Recognised by its template, never by its title, which a person typed: the template of any kind that
 * closes the deal, and any template such a kind was ever drawn from, since replacing one does not stop its
 * documents closing. A template that a kind which closes nothing uses today is that kind's.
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
 * No paper row says which deal a hand-made document is for, so the client's signers do: every deal of
 * theirs it could close, open or won by hand before an SOW was heard of. One deal is stamped. With more
 * than one, nothing is stamped and a person is asked: guessing which deal a contract closes costs money.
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
    // The one owner they all share; the shared queue if not.
    ownerId: owners.size === 1 ? [...owners][0]! : null,
    dueAt: firstResponseDueAt(new Date()),
  });
}
