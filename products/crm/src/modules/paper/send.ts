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
import { quoteNoOf, thePaperFirst } from "./quote-kind";
import { acceptSignedQuote } from "@/modules/proposals/quotes";
import { checkKeyHolder, checkPaperTemplates, reasonText, templateGoneText } from "./templates";

/**
 * Nothing here is ever sent without a person pressing Send, and Corsac is asked what state the draft is in
 * first, because a rep may have sent it from there.
 */

type Paper = typeof dealPapers.$inferSelect;

type SendOutcome =
  | { ok: true; status: PaperStatus; /** False when Corsac sends no mail: nobody was emailed. */ emailed: boolean }
  | { ok: false; error: string; blockers?: string[] };

/** The purpose where the draft filled one, else the scope. */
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
 * However the paper left (Send here, Send inside Corsac, a signature on the webhook, the nightly sync),
 * its task is done and the audit says how Fennec found out. Only the Send button records a person and a
 * timeline entry, because only there does Fennec know who it was.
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

const ENDED: Partial<Record<PaperStatus, string>> = { completed: "was signed", declined: "was declined", expired: "expired before it was signed" };

/**
 * Corsac tells nobody who works here, since the document there is Fennec's own. Called once, by whichever
 * of the webhook and the sync moves the row.
 */
export async function paperEnded(tx: DbOrTx, paper: Pick<Paper, "id" | "dealId" | "kind" | "sentBy">, status: PaperStatus): Promise<void> {
  // The customer signed the quote itself: it is accepted, whoever is told.
  if (status === "completed" && quoteNoOf(paper.kind) !== null) await acceptSignedQuote(tx, paper.id);
  const ended = ENDED[status];
  if (!ended) return;
  const [deal] = await tx.select({ title: deals.title, ownerId: deals.ownerId }).from(deals).where(eq(deals.id, paper.dealId)).limit(1);
  const who = [...new Set([paper.sentBy, deal?.ownerId].filter((id): id is string => Boolean(id)))];
  if (!deal || who.length === 0) return;
  await notifyUsers(tx, who, {
    title: `${thePaperFirst(await paperKindLabel(tx, paper.kind, paper.dealId))} ${ended}`,
    body: deal.title,
    url: `/deals/${paper.dealId}`,
    tag: `paper-ended:${paper.id}`,
  });
}

/**
 * Forward only. A draft Corsac no longer has was deleted there, and is recorded so a person can prepare it
 * again. But "not found" is also what Corsac says to a key from a different account, about every document,
 * so a missing one counts as deleted only when the key can still see the template this instance is
 * configured with today. Otherwise every rep could draw a second NDA.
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
 * Moved to what Corsac says, as `syncPaper` does, and whether Corsac answered at all. No answer leaves
 * Fennec's own copy as it was.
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
    if (row && !doc.testMode) await paperEnded(tx, paper, status);
    // At Corsac's own times. A test document proves nothing.
    if (row && !doc.testMode) {
      await recordPaper(tx, paper, status, {
        sentAt: doc.sentAt ? new Date(doc.sentAt) : paper.sentAt,
        completedAt: doc.completedAt ? new Date(doc.completedAt) : paper.completedAt,
      }, now);
    }
    // The suite's `document.completed` is the live path; this is the backstop, with the same stamp. Whichever
    // gets there first is the one that counts.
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
 * Only a required subject box that is empty blocks Send. An optional one left empty means the template's
 * printed wording stands, and boxes left for the counterparty are theirs to fill at signing.
 */
function sendBlockers(paper: Pick<Paper, "kind" | "fieldIds">, doc: CorsacDocument): string[] {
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
    await paperLeftDraft(tx, paper, paperStatusFor(sent.value.status), "send", now);
    if (!sent.value.testMode) {
      await recordPaper(tx, paper, paperStatusFor(sent.value.status), {
        sentAt: sent.value.sentAt ? new Date(sent.value.sentAt) : now,
        completedAt: sent.value.completedAt ? new Date(sent.value.completedAt) : null,
      }, now);
    }
    // A person did this, so it is a touch on the deal and belongs on the timeline. Preparation, which nobody
    // did, deliberately does not.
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
 * Fetched when asked for and never stored: it is a bearer credential for the counterparty's signature.
 * Corsac serves it only while the document is out for signature.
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
 * Catches a draft sent or deleted from inside Corsac, which Fennec is otherwise never told about. With
 * `paperId`, that one paper only (`queuePaperSync`). Idempotent.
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
 * Tells the admins about a template Corsac no longer gives this instance's key, before a deal fails on it.
 * Told once: the ids told are kept in `PAPER_TEMPLATES_REPORTED_MARK` until Corsac gives the template
 * again, nothing names it, or `paper_templates` is saved. One Corsac could not be asked about keeps its
 * place, so an outage neither repeats a notice nor forgets one.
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
        url: "/settings/integrations#paper-templates",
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
