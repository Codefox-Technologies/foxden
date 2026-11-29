import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { appSettings, brands, type CorsacPaperKind, dealPapers, deals, type PaperStatus, pipelines, QUOTE_KIND, tasks } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import {
  type CorsacDocument,
  getDocument,
  getTemplate,
  sendDocument,
  signingUrl,
  whoAmI,
} from "@/modules/integrations/corsac/client";
import { recordMissedViews } from "@/modules/capture/corsac-activity";
import { counterpartyNames, recordClosingSigned } from "@/modules/deals/sow-signed";
import { recordPaper } from "@/modules/milestones/service";
import { notifyUsers } from "@/modules/notifications/service";
import { getSettings, PAPER_TEMPLATES_REPORTED_MARK } from "@/modules/settings/registry";
import { templateFor } from "./config";
import { paperStatusFor } from "./service";
import { activePaperKinds, closesDeal, dealPaperKind, paperKindLabel } from "./kinds";
import { checkKeyHolder, checkPaperTemplates, reasonText, templateGoneText } from "./templates";

/**
 * The one thing the human does: press Send, with the buyer still on the line.
 *
 * Sending stays an explicit act — it is simply one click instead of twenty
 * minutes. Nothing in this feature is ever in a sent state without a person
 * having pressed this, and Corsac is asked what state the draft is really in
 * before anything is sent, because a rep may have opened it there first.
 */

type Paper = typeof dealPapers.$inferSelect;

type SendOutcome =
  | { ok: true; status: PaperStatus; /** False when Corsac sends no mail: nobody was emailed. */ emailed: boolean }
  | { ok: false; error: string; blockers?: string[] };

/** The draft's editable line: the purpose where it filled one, else the scope (`subjectFactOf`). */
const lineOf = (fieldIds: Record<string, string>) => ("purpose" in fieldIds ? "purpose" : "scope") as "purpose" | "scope";

async function paperFor(db: DbOrTx, dealId: string, kind: CorsacPaperKind): Promise<Paper | null> {
  const [paper] = await db
    .select()
    .from(dealPapers)
    .where(and(eq(dealPapers.dealId, dealId), eq(dealPapers.kind, kind)))
    .limit(1);
  return paper ?? null;
}

/**
 * What leaving the draft state means for everything around the row, whichever
 * way it happened — Send here, Send inside Corsac, a signature arriving on the
 * webhook, the nightly sync. The "send it on the call" task is done; the audit
 * says the paper left, and how Fennec found out. Only the Send button records a
 * person and a timeline entry, because only there does Fennec know who it was.
 */
export async function paperLeftDraft(
  tx: DbOrTx,
  paper: Pick<Paper, "id" | "dealId" | "kind" | "taskId" | "corsacDocumentId">,
  status: PaperStatus,
  via: "send" | "corsac" | "webhook",
  now = new Date(),
): Promise<void> {
  if (paper.taskId) {
    await tx
      .update(tasks)
      .set({ completedAt: now })
      .where(and(eq(tasks.id, paper.taskId), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  }
  if (via !== "send") {
    await writeAudit(tx, {
      action: `paper.${status}`,
      entityType: "deal",
      entityId: paper.dealId,
      after: { paperId: paper.id, kind: paper.kind, corsacDocumentId: paper.corsacDocumentId, via },
    });
  }
}

/**
 * Move Fennec's record to what Corsac says, forward only.
 *
 * A DRAFT Corsac no longer has was deleted there, and is recorded as such,
 * which is what lets a person prepare it again. But "not found" is also what
 * Corsac says to a key minted by a different account, about every document at
 * once — taking that at its word would mark every open paper deleted the day
 * somebody re-mints the key, and every rep could then draw a second NDA. So a
 * missing document only counts as deleted when the key can still see the
 * template this instance is configured with today (not the one the paper was
 * drawn from, which may since have been retired).
 */
export async function syncPaper(db: DbOrTx, paper: Paper, now = new Date()): Promise<PaperStatus> {
  if (!paper.corsacDocumentId) return paper.status;
  const res = await getDocument(paper.corsacDocumentId);
  if (!res.ok) {
    if (res.reason !== "not_found" || paper.status !== "draft" || paper.kind === "quote") return paper.status;
    const configured = await configuredTemplate(db, paper.dealId, paper.kind);
    const keyWorks = configured ? (await getTemplate(configured)).ok : false;
    if (!keyWorks) {
      console.warn(`[paper] ${paper.id}: document not found and the key cannot vouch for itself; left as ${paper.status}`);
      return paper.status;
    }
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(dealPapers)
        .set({ status: "discarded", updatedAt: now })
        .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, paper.status)))
        .returning({ id: dealPapers.id });
      if (row && paper.taskId) {
        await tx
          .update(tasks)
          .set({ title: `${await paperKindLabel(tx, paper.kind, paper.dealId)} was deleted in Corsac: prepare it again if it is still needed` })
          .where(and(eq(tasks.id, paper.taskId), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
      }
    });
    return "discarded";
  }
  return recordCorsacState(db, paper, res.value, now);
}

/**
 * Fennec's copy of one paper against Corsac's, now (a Library room's gate asking whether the deal's
 * document is still signed): moved to what Corsac says, as `syncPaper` moves it, and whether Corsac
 * answered at all. A Corsac that is not set up or does not answer leaves Fennec's own copy as it was.
 */
export async function recheckPaper(
  db: DbOrTx,
  paper: Paper,
  now = new Date(),
): Promise<{ status: PaperStatus; checked: boolean; doc: CorsacDocument | null }> {
  if (!paper.corsacDocumentId || !features.corsacPaper()) return { status: paper.status, checked: false, doc: null };
  const res = await getDocument(paper.corsacDocumentId);
  if (!res.ok) return { status: paper.status, checked: false, doc: null };
  return { status: await recordCorsacState(db, paper, res.value, now), checked: true, doc: res.value };
}

async function configuredTemplate(db: DbOrTx, dealId: string, kind: Paper["kind"]): Promise<string | null> {
  if (kind === QUOTE_KIND) return null;
  const own = await dealPaperKind(db, dealId, kind);
  if (own?.templateId) return own.templateId;
  const [row] = await db
    .select({ slug: brands.slug })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .where(eq(deals.id, dealId))
    .limit(1);
  return templateFor((await getSettings(db)).paperTemplates, row?.slug ?? null, kind);
}

async function recordCorsacState(db: DbOrTx, paper: Paper, doc: CorsacDocument, now: Date): Promise<PaperStatus> {
  const status = paperStatusFor(doc.status);
  // An open does not change the status, so it is caught up before the early return.
  if (paper.status === "sent" || status !== paper.status) await recordMissedViews(db, doc);
  if (status === paper.status) return status;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(dealPapers)
      .set({
        status,
        sentAt: paper.sentAt ?? (doc.sentAt ? new Date(doc.sentAt) : null),
        completedAt: paper.completedAt ?? (doc.completedAt ? new Date(doc.completedAt) : null),
        updatedAt: now,
      })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, paper.status)))
      .returning({ id: dealPapers.id });
    if (row && paper.status === "draft") await paperLeftDraft(tx, paper, status, "corsac", now);
    // The milestone log: a document sent or signed, at Corsac's own times. A test
    // document is practice and proves nothing.
    if (row && !doc.testMode) {
      await recordPaper(tx, paper, status, {
        sentAt: doc.sentAt ? new Date(doc.sentAt) : paper.sentAt,
        completedAt: doc.completedAt ? new Date(doc.completedAt) : paper.completedAt,
      }, now);
    }
    // Play 18: the suite rail's `document.completed` is the live path for a
    // signed closing document (a kind that closes the deal, DEAL-01); asking Corsac here — the 03:30 sync, or a Send that finds the
    // document already done — is the backstop for Fennec's own paper. Same
    // stamp as the webhook's, and whichever of the two gets there first is the
    // one that counts.
    if (row && status === "completed" && !doc.testMode && (await closesDeal(tx, paper.dealId, paper.kind))) {
      await recordClosingSigned(tx, {
        dealId: paper.dealId,
        documentId: doc.id,
        documentTitle: doc.title,
        signedAt: doc.completedAt ? new Date(doc.completedAt) : now,
        signers: await counterpartyNames(
          tx,
          doc.recipients.filter((r) => r.role === "signer" && r.completedAt),
        ),
      });
    }
  });
  return status;
}

/**
 * Why Send is refused, in words: a REQUIRED subject box that is empty — an NDA
 * whose template says it must name a purpose, naming none.
 *
 * Only a required one. Corsac strips an editable default when a document is
 * saved as a template, so a template cannot carry "general wording" in the box
 * itself; where it has any, it is printed in the document, and an optional box
 * left empty means that printed wording stands — the play's fallback, not a
 * defect. Boxes left for the counterparty (their title, their registration
 * number) are theirs to fill at signing and never block either.
 */
export function sendBlockers(paper: Pick<Paper, "kind" | "fieldIds">, doc: CorsacDocument): string[] {
  if (paper.kind === QUOTE_KIND) return [];
  const fact = lineOf(paper.fieldIds);
  const fieldId = paper.fieldIds[fact];
  if (!fieldId) return [];
  const field = doc.fields.find((f) => f.id === fieldId);
  if (field?.required && !field.value?.trim()) {
    return [`The ${fact} line is empty; write it in Corsac, then send.`];
  }
  return [];
}

export async function sendPaper(
  db: DbOrTx,
  input: { dealId: string; kind: CorsacPaperKind; actorUserId: string },
  now = new Date(),
): Promise<SendOutcome> {
  const label = await paperKindLabel(db, input.kind, input.dealId);
  if (!features.corsacPaper()) return { ok: false, error: reasonText("not_configured") };
  const paper = await paperFor(db, input.dealId, input.kind);
  if (!paper) return { ok: false, error: `There is no ${label} on this deal yet.` };
  if (paper.status !== "draft" || !paper.corsacDocumentId) {
    return { ok: false, error: `The ${label} is ${paper.status}; only a draft can be sent.` };
  }

  const current = await getDocument(paper.corsacDocumentId);
  if (!current.ok) {
    if (current.reason === "not_found" && (await syncPaper(db, paper, now)) === "discarded") {
      return { ok: false, error: `The ${label} draft was deleted in Corsac. Prepare it again.` };
    }
    return { ok: false, error: reasonText(current.reason, current.detail) };
  }
  if (current.value.status !== "draft") {
    const status = await recordCorsacState(db, paper, current.value, now);
    return { ok: false, error: `The ${label} was already ${status} in Corsac.` };
  }
  const blockers = sendBlockers(paper, current.value);
  if (blockers.length) return { ok: false, error: blockers[0]!, blockers };

  const subjectFieldId = paper.fieldIds[lineOf(paper.fieldIds)];
  const sentSubject = subjectFieldId
    ? (current.value.fields.find((f) => f.id === subjectFieldId)?.value ?? null)
    : null;

  const sent = await sendDocument(paper.corsacDocumentId, `paper-send:${paper.id}`);
  if (!sent.ok) {
    if (sent.reason === "conflict") {
      await syncPaper(db, paper, now);
      return { ok: false, error: `The ${label} is no longer a draft in Corsac.` };
    }
    return { ok: false, error: reasonText(sent.reason, sent.detail) };
  }

  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(dealPapers)
      .set({
        status: paperStatusFor(sent.value.status),
        sentAt: sent.value.sentAt ? new Date(sent.value.sentAt) : now,
        sentBy: input.actorUserId,
        sentSubject,
        updatedAt: now,
      })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, "draft")))
      .returning({ id: dealPapers.id });
    if (!row) return;
    // The task was "send it on the call". It is sent.
    await paperLeftDraft(tx, paper, paperStatusFor(sent.value.status), "send", now);
    if (!sent.value.testMode) {
      await recordPaper(tx, paper, paperStatusFor(sent.value.status), {
        sentAt: sent.value.sentAt ? new Date(sent.value.sentAt) : now,
        completedAt: sent.value.completedAt ? new Date(sent.value.completedAt) : null,
      }, now);
    }
    // A person did this, so it is a touch on the deal, and it belongs on the
    // timeline beside the call it was sent on. Preparation, which nobody did,
    // is deliberately not.
    await recordActivity(tx, {
      kind: "system",
      subjectType: "deal",
      subjectId: input.dealId,
      contactId: paper.contactId,
      actorUserId: input.actorUserId,
      title: `${label} sent for signature: ${sent.value.title}`,
      body: sentSubject ? `${lineOf(paper.fieldIds) === "purpose" ? "Purpose" : "Scope"}: ${sentSubject}` : null,
      payload: { source: "paper", paperId: paper.id, kind: input.kind, corsacDocumentId: paper.corsacDocumentId },
      occurredAt: now,
    });
    await writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "paper.sent",
      entityType: "deal",
      entityId: input.dealId,
      after: {
        paperId: paper.id,
        kind: input.kind,
        corsacDocumentId: paper.corsacDocumentId,
        subjectEdited: paper.subject !== null && sentSubject !== null && sentSubject.trim() !== paper.subject.trim(),
      },
    });
  });
  return { ok: true, status: paperStatusFor(sent.value.status), emailed: sent.value.emailed !== false };
}

/**
 * The counterparty's signing link, to paste into the call — the moment this
 * play exists for. Fetched when asked for and never stored: it is a bearer
 * credential for their signature. Corsac serves it only while the document is
 * out for signature.
 */
export async function paperSigningLink(
  db: DbOrTx,
  input: { dealId: string; kind: CorsacPaperKind },
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const label = await paperKindLabel(db, input.kind, input.dealId);
  if (!features.corsacPaper()) return { ok: false, error: reasonText("not_configured") };
  const paper = await paperFor(db, input.dealId, input.kind);
  if (!paper || paper.status !== "sent" || !paper.counterpartyRecipientId) {
    return { ok: false, error: `The ${label} is not out for signature, so there is no link to share.` };
  }
  const res = await signingUrl(paper.counterpartyRecipientId);
  if (res.ok) return { ok: true, url: res.value };
  if (res.reason === "conflict") {
    const status = await syncPaper(db, paper);
    return { ok: false, error: `The ${label} is ${status}; its signing link is closed.` };
  }
  return { ok: false, error: reasonText(res.reason, res.detail) };
}

/**
 * The nightly reconciliation: every paper still in flight, against Corsac.
 * Catches a draft sent or deleted from inside Corsac, which Fennec is otherwise
 * never told about — without it, "prepared but never sent" would count papers
 * that were sent. With `paperId`, that one paper only: what Corsac's webhook
 * asks for the moment it says something about one (`queuePaperSync`).
 * Idempotent: a paper Corsac still has where Fennec has it is left alone.
 */
export async function syncOpenPapers(db: DbOrTx, now = new Date(), paperId?: string): Promise<number> {
  const open = await db
    .select()
    .from(dealPapers)
    .where(and(inArray(dealPapers.status, ["draft", "sent"]), isNotNull(dealPapers.corsacDocumentId), paperId ? eq(dealPapers.id, paperId) : undefined))
    .limit(500);
  let changed = 0;
  for (const paper of open) {
    if ((await syncPaper(db, paper, now)) !== paper.status) changed += 1;
  }
  return changed;
}

/**
 * The daily look at every template paper is drawn from (`paper_templates` and
 * every active kind of every pipeline, as Settings shows them): one Corsac no longer gives
 * this instance's key is told to the admins before a deal reaches its stage
 * and fails on it, in the words a save of it is refused with.
 * Told once: the ids told are remembered in `PAPER_TEMPLATES_REPORTED_MARK`,
 * a template drops out of it once Corsac gives it again (or nothing names it),
 * and saving `paper_templates` clears it. One Corsac could not be asked about
 * keeps its place, so an outage neither repeats a notice nor forgets one.
 * Returns the ids told about this time.
 */
export async function reportUnreadablePaperTemplates(
  db: DbOrTx,
  get: typeof getTemplate = getTemplate,
  who: typeof whoAmI = whoAmI,
): Promise<string[]> {
  const [settings, kinds] = await Promise.all([getSettings(db), activePaperKinds(db)]);
  const rows = await checkPaperTemplates(settings.paperTemplates, kinds, get);
  const gone = rows.filter((r) => r.reason === "not_found");
  const holder = gone.length ? (await checkKeyHolder(who)).holder : null;
  return db.transaction(async (tx) => {
    const [mark] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, PAPER_TEMPLATES_REPORTED_MARK));
    const told = new Set(mark?.value.split(",").filter(Boolean));
    const fresh = gone.filter((r) => !told.has(r.templateId));
    for (const row of fresh) {
      await notifyUsers(tx, "admins", {
        title: `${row.usedFor.join(", ")} template not found in Corsac`,
        body: templateGoneText(row.templateId, holder),
        url: "/settings/options#paper-templates",
        tag: `paper-template:${row.templateId}`,
      });
    }
    const unasked = rows.filter((r) => r.reason && r.reason !== "not_found" && told.has(r.templateId));
    const keep = [...gone, ...unasked].map((r) => r.templateId).join(",");
    if (keep) {
      await tx
        .insert(appSettings)
        .values({ key: PAPER_TEMPLATES_REPORTED_MARK, value: keep })
        .onConflictDoUpdate({ target: appSettings.key, set: { value: keep, updatedAt: new Date() } });
    } else if (mark) {
      await tx.delete(appSettings).where(eq(appSettings.key, PAPER_TEMPLATES_REPORTED_MARK));
    }
    return fresh.map((r) => r.templateId);
  });
}
