import { and, eq, isNull, sql } from "drizzle-orm";
import { businessDateString, closeOfBusiness } from "@/common/business-days";
import { newId } from "@/common/ids";
import { businessTimeZone, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  brands,
  companies,
  contacts,
  type CorsacPaperKind,
  dealPapers,
  deals,
  type PaperRequest,
  pipelines,
  priceLists,
  tasks,
} from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import {
  type CorsacDocument,
  type CorsacDocumentStatus,
  type CorsacFailReason,
  createFromTemplate,
  deleteDraft,
  getDocument,
  getTemplate,
} from "@/modules/integrations/corsac/client";
import { enqueueJob } from "@/modules/jobs/service";
import { createQuote } from "@/modules/proposals/quotes";
import { notifyUsers } from "@/modules/notifications/service";
import { getSettings } from "@/modules/settings/registry";
import { createTask } from "@/modules/tasks/service";
import type { LlmClient } from "@codefox/shared/ai/index.ts";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { fieldMapFor } from "./config";
import { dealPaperKind, dealPaperKinds, kindTemplate, paperKindLabel, subjectFactOf } from "./kinds";
import { boxCapacity, draftRecipientFor, effectiveDate, mapDraftFields, planDraft } from "./plan";
import { draftSubject, MAX_SUBJECT_CHARS, subjectSources } from "./subject";
import { reasonText } from "./templates";

/**
 * A stage writes a row, a task and a job in the automation transaction; the job draws the draft in Corsac
 * outside any transaction, so Corsac being down never fails a lead. Three idempotency layers: the outbox
 * key `paper:{deal}:{kind}`; the `deal_papers (deal_id, kind)` UNIQUE row, in any state, so a re-qualified
 * deal never gets a second NDA; and the same key as Corsac's `Idempotency-Key`. Nothing here sends
 * anything.
 */

/** Naming the check in the task is what gets the editable line looked at. */
const readyTask = (label: string, line: string | null) =>
  line ? `${label} ready: check the ${line} line, then send it` : `${label} ready: check it, then send it`;

function failedTaskTitle(label: string): string {
  return `${label} could not be prepared: draw it up by hand`;
}

/** Null when the deal's pipeline offers no such kind. */
async function kindFor(tx: DbOrTx, deal: DealForPaper, kind: string): Promise<{ label: string; templateId: string | null; line: string | null } | null> {
  const row = await dealPaperKind(tx, deal.id, kind);
  if (!row) return null;
  const settings = await getSettings(tx);
  const templateId = kindTemplate(row, settings.paperTemplates, deal.brandSlug);
  // The box the template fills, if it fills one.
  const facts = templateId ? fieldMapFor(settings.paperFields, templateId).facts : {};
  return { label: row.label, templateId, line: facts.purpose ? "purpose" : facts.scope ? "scope" : null };
}

/**
 * A deliberate re-prepare is a new request with a new key, and must not replay the old one from Corsac's
 * 24-hour idempotency store.
 */
function paperJobKey(dealId: string, kind: CorsacPaperKind, attempt: number): string {
  return attempt <= 1 ? `paper:${dealId}:${kind}` : `paper:${dealId}:${kind}:${attempt}`;
}

export function paperStatusFor(status: CorsacDocumentStatus) {
  return status === "pending" ? ("sent" as const) : status;
}

interface DealForPaper {
  id: string;
  title: string;
  ownerId: string | null;
  contactId: string;
  companyId: string | null;
  brandSlug: string;
}

async function dealForPaper(tx: DbOrTx, dealId: string): Promise<DealForPaper | null> {
  const [row] = await tx
    .select({
      id: deals.id,
      title: deals.title,
      ownerId: deals.ownerId,
      contactId: deals.contactId,
      // The deal's own company, else the company its contact works at: the person the NDA is bound to, so never
      // somebody else's firm.
      companyId: sql<string | null>`coalesce(${deals.companyId}, ${contacts.companyId})`,
      brandSlug: brands.slug,
    })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .where(eq(deals.id, dealId))
    .limit(1);
  return row ?? null;
}

/**
 * In the caller's transaction. Null when nothing was staged: the feature is off, no template is configured
 * for this kind, or the deal already has one. None of those is an error or leaves a trace.
 */
export async function stagePaper(
  tx: DbOrTx,
  input: { dealId: string; kind: CorsacPaperKind; now?: Date },
): Promise<string | null> {
  if (!features.corsacPaper()) return null;
  const deal = await dealForPaper(tx, input.dealId);
  if (!deal) return null;
  const kind = await kindFor(tx, deal, input.kind);
  const templateId = kind?.templateId;
  if (!kind || !templateId) return null;

  const id = newId("ppr");
  const [row] = await tx
    .insert(dealPapers)
    .values({
      id,
      dealId: deal.id,
      kind: input.kind,
      templateId,
      contactId: deal.contactId,
      companyId: deal.companyId,
    })
    .onConflictDoNothing({ target: [dealPapers.dealId, dealPapers.kind] })
    .returning({ id: dealPapers.id });
  if (!row) return null;

  // Created with the row and never again, so there is one per deal and kind however often the rule fires. It
  // still appears when Corsac is down.
  const taskId = await createTask(tx, {
    title: readyTask(kind.label, kind.line),
    body: `Prepared in Corsac, not sent. Open the deal to ${kind.line ? `read the ${kind.line} line` : "check it"} and send it while the buyer is on the call.`,
    dealId: deal.id,
    contactId: deal.contactId,
    ownerId: deal.ownerId,
    dueAt: closeOfBusiness(input.now ?? new Date()),
  });
  await tx.update(dealPapers).set({ taskId }).where(eq(dealPapers.id, id));
  await enqueueJob(tx, "paper.prepare", { paperId: id }, { idempotencyKey: paperJobKey(deal.id, input.kind, 1) });
  return id;
}

/**
 * A quote with no lines and no value: a number nobody chose must never reach a customer. A price list is
 * attached only when its currency is the deal's, since `createQuote` lets a list override the currency.
 * One per deal, ever, on the same `deal_papers` UNIQUE row: a rep who deletes the shell has decided about
 * it.
 */
export async function prepareQuoteShell(
  tx: DbOrTx,
  input: { dealId: string; now?: Date },
): Promise<string | null> {
  if (!features.corsacPaper()) return null; // dark with the rest of the play
  const now = input.now ?? new Date();
  const [deal] = await tx
    .select({ id: deals.id, title: deals.title, currency: deals.currency, brandSlug: brands.slug })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .where(eq(deals.id, input.dealId))
    .limit(1);
  if (!deal) return null;
  // Only where the pipeline has a kind that closes the deal with a template: one that draws only other paper
  // has not asked for quotes to appear.
  const { paperTemplates } = await getSettings(tx);
  const closing = (await dealPaperKinds(tx, deal.id)).filter((k) => k.active && k.closesDeal);
  if (!closing.some((k) => kindTemplate(k, paperTemplates, deal.brandSlug))) return null;

  const id = newId("ppr");
  const [row] = await tx
    .insert(dealPapers)
    .values({ id, dealId: deal.id, kind: "quote" })
    .onConflictDoNothing({ target: [dealPapers.dealId, dealPapers.kind] })
    .returning({ id: dealPapers.id });
  if (!row) return null;

  const [list] = features.module("catalogue")
    ? await tx
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(and(eq(priceLists.isDefault, true), eq(priceLists.active, true), eq(priceLists.currency, deal.currency)))
        .limit(1)
    : [];
  const { quoteId } = await createQuote(
    tx,
    {
      dealId: deal.id,
      name: deal.title,
      quoteDate: businessDateString(now),
      status: "draft",
      ...(list ? { priceListId: list.id } : {}),
    },
    null,
  );
  await tx
    .update(dealPapers)
    .set({ status: "draft", proposalId: quoteId, preparedAt: now, updatedAt: now })
    .where(eq(dealPapers.id, id));
  return quoteId;
}

type PrepareOutcome = { ok: true; paperId: string } | { ok: false; error: string };

/**
 * Only for a deal with no paper, after a failure, or after the draft was deleted in Corsac. Anything else
 * is refused: a new draft must never silently replace one that already went out.
 */
export async function preparePaperNow(
  tx: DbOrTx,
  input: { dealId: string; kind: CorsacPaperKind; actorUserId: string | null; now?: Date },
): Promise<PrepareOutcome> {
  if (!features.corsacPaper()) {
    return { ok: false, error: reasonText("not_configured") };
  }
  const deal = await dealForPaper(tx, input.dealId);
  if (!deal) return { ok: false, error: "Opportunity not found." };
  const kind = await kindFor(tx, deal, input.kind);
  if (!kind) {
    return { ok: false, error: `This opportunity's pipeline sends no “${input.kind}”: a manager adds it with Edit list… on the deal's agreements card, or set_paper_kind.` };
  }
  const { label, templateId } = kind;
  if (!templateId) {
    return { ok: false, error: `No ${label} template is configured. Set one in Settings → Integrations (paper_templates).` };
  }

  const [existing] = await tx
    .select()
    .from(dealPapers)
    .where(and(eq(dealPapers.dealId, deal.id), eq(dealPapers.kind, input.kind)))
    .for("update")
    .limit(1);

  if (!existing) {
    const paperId = await stagePaper(tx, { dealId: deal.id, kind: input.kind, now: input.now });
    if (!paperId) return { ok: false, error: `The ${label} is already being prepared.` };
    await writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "paper.requested",
      entityType: "deal",
      entityId: deal.id,
      after: { paperId, kind: input.kind },
    });
    return { ok: true, paperId };
  }
  if (existing.status !== "failed" && existing.status !== "discarded") {
    return { ok: false, error: `This deal already has an ${label} (${existing.status}).` };
  }

  const attempt = existing.attempt + 1;
  await tx
    .update(dealPapers)
    .set({
      status: "preparing",
      attempt,
      templateId,
      contactId: deal.contactId,
      companyId: deal.companyId,
      corsacDocumentId: null,
      counterpartyRecipientId: null,
      prefill: {},
      fieldIds: {},
      subject: null,
      subjectConfidence: null,
      subjectEvidence: null,
      subjectSources: null,
      subjectVersion: null,
      subjectOverride: null,
      sentSubject: null,
      // A new attempt is planned from live data again.
      request: null,
      error: null,
      failedAt: null,
      preparedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(dealPapers.id, existing.id));

  // Back to the ready wording if the task is still open; a fresh one if it was closed, since that rep has
  // not seen this attempt.
  const reopened = existing.taskId
    ? await tx
        .update(tasks)
        .set({ title: readyTask(label, kind.line), dueAt: closeOfBusiness(input.now ?? new Date()) })
        .where(and(eq(tasks.id, existing.taskId), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))))
        .returning({ id: tasks.id })
    : [];
  if (reopened.length === 0) {
    const taskId = await createTask(tx, {
      title: readyTask(label, kind.line),
      dealId: deal.id,
      contactId: deal.contactId,
      ownerId: deal.ownerId,
      dueAt: closeOfBusiness(input.now ?? new Date()),
    });
    await tx.update(dealPapers).set({ taskId }).where(eq(dealPapers.id, existing.id));
  }

  await enqueueJob(tx, "paper.prepare", { paperId: existing.id }, {
    idempotencyKey: paperJobKey(deal.id, input.kind, attempt),
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "paper.reprepared",
    entityType: "deal",
    entityId: deal.id,
    before: { status: existing.status, error: existing.error },
    after: { paperId: existing.id, kind: input.kind, attempt },
  });
  return { ok: true, paperId: existing.id };
}

/**
 * Shown on the card, the task and a push: a silent failure would leave the rep on the call with nothing to
 * send.
 */
async function failPaper(
  db: DbOrTx,
  paper: typeof dealPapers.$inferSelect,
  kind: CorsacPaperKind,
  error: string,
): Promise<void> {
  const label = await paperKindLabel(db, kind, paper.dealId);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(dealPapers)
      .set({ status: "failed", error: error.slice(0, 500), failedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, "preparing")))
      .returning({ id: dealPapers.id });
    if (!row) return;
    if (paper.taskId) {
      await tx
        .update(tasks)
        .set({
          title: failedTaskTitle(label),
          body: `Fennec could not prepare the ${label} in Corsac: ${error} Retry from the deal page once it is fixed, or draw it up by hand.`,
        })
        .where(and(eq(tasks.id, paper.taskId), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
    }
    const [deal] = await tx
      .select({ ownerId: deals.ownerId, title: deals.title })
      .from(deals)
      .where(eq(deals.id, paper.dealId))
      .limit(1);
    await notifyUsers(tx, deal?.ownerId ? [deal.ownerId] : "admins", {
      title: `${label} could not be prepared`,
      body: `${deal?.title ?? "A deal"}: ${error}`.slice(0, 240),
      url: `/deals/${paper.dealId}`,
      kind: "attention",
    });
    await writeAudit(tx, {
      action: "paper.failed",
      entityType: "deal",
      entityId: paper.dealId,
      after: { paperId: paper.id, kind, error },
    });
  });
}

function verdict(
  res: { reason: CorsacFailReason; status?: number; detail?: string },
  job: { attempts: number; maxAttempts: number },
  templateId: string,
): { retry: true; message: string } | { retry: false; error: string } {
  if (res.reason === "retry" && job.attempts < job.maxAttempts) {
    return { retry: true, message: `paper.prepare: Corsac unavailable (${res.status ?? "no answer"}), retrying` };
  }
  return { retry: false, error: reasonText(res.reason, res.detail, templateId) };
}

/**
 * Runs outside a transaction, because a network call must not hold one open, and re-reads the row first,
 * so a paper no longer preparing does nothing. Throws only to ask the outbox for another attempt. If the
 * last attempt dies on something else, the row is failed too, or the card would say "Preparing…" for good.
 */
export async function runPaperPrepare(
  db: DbOrTx,
  paperId: string,
  job: { attempts: number; maxAttempts: number },
  now = new Date(),
  client: LlmClient = fennecGatewayClient(),
): Promise<void> {
  try {
    await preparePaper(db, paperId, job, now, client);
  } catch (err) {
    if (job.attempts >= job.maxAttempts) {
      const [paper] = await db.select().from(dealPapers).where(eq(dealPapers.id, paperId)).limit(1);
      if (paper && paper.status === "preparing" && paper.kind !== "quote") {
        await failPaper(db, paper, paper.kind, "Preparation stopped on an unexpected error. Prepare it again, or draw it up by hand.");
      }
    }
    throw err;
  }
}

async function preparePaper(
  db: DbOrTx,
  paperId: string,
  job: { attempts: number; maxAttempts: number },
  now: Date,
  client: LlmClient,
): Promise<void> {
  const [paper] = await db.select().from(dealPapers).where(eq(dealPapers.id, paperId)).limit(1);
  if (!paper || paper.status !== "preparing" || paper.kind === "quote" || !paper.templateId) return;
  const kind = paper.kind;
  if (!features.corsacPaper()) {
    return failPaper(db, paper, kind, "Corsac is no longer configured on this instance.");
  }

  const template = await getTemplate(paper.templateId);
  if (!template.ok) {
    const v = verdict(template, job, paper.templateId);
    if (v.retry) throw new Error(v.message);
    return failPaper(db, paper, kind, v.error);
  }
  if (template.value.kind !== "template") {
    return failPaper(db, paper, kind, `${paper.templateId} is a document, not a template; check paper_templates.`);
  }

  // The body is planned once per attempt and frozen on the row: Corsac's Idempotency-Key compares the whole
  // body, so a rebuilt one (a new date after midnight) would be refused and the first draft orphaned.
  let request = paper.request;
  let subjectOutcome: string | null = null;
  if (!request) {
    const planned = await planFor(db, paper, kind, template.value, client);
    if ("error" in planned) return failPaper(db, paper, kind, planned.error);
    request = planned.request;
    subjectOutcome = planned.subjectOutcome;
    await db
      .update(dealPapers)
      .set({ request, updatedAt: now })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, "preparing")));
  }

  const created = await createFromTemplate(
    paper.templateId,
    { ...request.body, source: { app: "fennec", kind: "deal", id: paper.dealId } },
    paperJobKey(paper.dealId, kind, paper.attempt),
  );
  if (!created.ok) {
    const v = verdict(created, job, paper.templateId);
    if (v.retry) throw new Error(v.message);
    return failPaper(db, paper, kind, v.error);
  }
  await recordDraft(db, paper, template.value, created.value, request, now, subjectOutcome);
}

/** Only if the row is still waiting for one. */
async function recordDraft(
  db: DbOrTx,
  paper: typeof dealPapers.$inferSelect,
  template: CorsacDocument,
  draft: CorsacDocument,
  request: PaperRequest,
  now: Date,
  subjectOutcome: string | null,
  fromStatus: "preparing" | "draft" = "preparing",
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [recorded] = await tx
      .update(dealPapers)
      .set({
        status: paperStatusFor(draft.status),
        corsacDocumentId: draft.id,
        prefill: request.sent,
        fieldIds: mapDraftFields(template, draft, request.templateFields, request.body.bindings) as Record<string, string>,
        counterpartyRecipientId: draftRecipientFor(template, draft, request.body.bindings, request.counterpartyRole),
        preparedAt: now,
        updatedAt: now,
      })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, fromStatus)))
      .returning({ id: dealPapers.id });
    if (!recorded) {
      // Re-prepared or discarded while we were talking to Corsac: the unsent draft stays there rather than being
      // attached to a row that has moved on.
      console.warn(`[paper] ${paper.id} changed during preparation; Corsac draft ${draft.id} left unattached`);
      return false;
    }
    await writeAudit(tx, {
      action: fromStatus === "preparing" ? "paper.prepared" : "paper.redrawn",
      entityType: "deal",
      entityId: paper.dealId,
      after: {
        paperId: paper.id,
        kind: paper.kind,
        corsacDocumentId: draft.id,
        facts: Object.keys(request.sent),
        ...(subjectOutcome ? { subject: subjectOutcome } : {}),
      },
    });
    return true;
  });
}

async function planFor(
  db: DbOrTx,
  paper: typeof dealPapers.$inferSelect,
  kind: CorsacPaperKind,
  template: CorsacDocument,
  client: LlmClient,
): Promise<{ request: PaperRequest; subjectOutcome: string | null } | { error: string }> {
  const [ctx] = await db
    .select({ contact: contacts, companyName: companies.name, brand: brands, ownerId: deals.ownerId })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .leftJoin(contacts, eq(contacts.id, paper.contactId ?? ""))
    .leftJoin(companies, eq(companies.id, paper.companyId ?? ""))
    .where(eq(deals.id, paper.dealId))
    .limit(1);
  if (!ctx) return { error: "The deal is gone." };
  if (!ctx.contact) return { error: "The contact this agreement was for has been deleted." };

  const settings = await getSettings(db);
  const map = fieldMapFor(settings.paperFields, template.id);
  const subjectFact = subjectFactOf(map);

  // Kept on the row: a retry must not pay for a second pass, or get a different answer from one.
  let subject: string | null = paper.subjectOverride ?? paper.subject;
  let subjectOutcome: string | null = null;
  const subjectField = template.fields.find((f) => f.id === map.facts[subjectFact]);
  if (!paper.subjectOverride && !paper.subjectVersion && settings.paperSubjectFromCalls && subjectField) {
    const drawn = await draftSubject(
      subjectFact,
      await subjectSources(db, paper.dealId),
      client,
      boxCapacity(subjectField),
      await paperKindLabel(db, paper.kind, paper.dealId),
      // The paper is drawn for the owner's deal, so the subject's AI is metered as theirs.
      ctx.ownerId ?? undefined,
    );
    subject = drawn.subject;
    subjectOutcome = drawn.why ? `${drawn.outcome}: ${drawn.why}` : drawn.outcome;
    await db
      .update(dealPapers)
      .set({
        subject: drawn.subject,
        subjectConfidence: drawn.confidence,
        subjectEvidence: drawn.evidence,
        subjectSources: drawn.sources,
        subjectVersion: drawn.version,
        updatedAt: new Date(),
      })
      .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, paper.status)));
  }

  const contactName = `${ctx.contact.firstName} ${ctx.contact.lastName}`.trim();
  const { brand } = ctx;
  const planned = planDraft({
    template,
    map,
    facts: {
      counterparty_name: ctx.companyName,
      signatory_name: contactName,
      signatory_title: ctx.contact.jobTitle,
      signatory_email: ctx.contact.email,
      // The day the deal reached the stage, not the day a retry ran.
      effective_date: effectiveDate(paper.createdAt, businessTimeZone()),
      our_company_name: brand.name,
      our_signatory_name: brand.signatoryName,
      our_signatory_title: brand.signatoryTitle,
      [subjectFact]: subject,
    },
    parties: {
      counterparty: ctx.contact.email ? { name: contactName || ctx.contact.email, email: ctx.contact.email } : null,
      us: brand.signatoryName && brand.signatoryEmail ? { name: brand.signatoryName, email: brand.signatoryEmail } : null,
    },
    missingParty: {
      counterparty: `${contactName || "The deal's contact"} has no email address, so there is nobody to bind the ${await paperKindLabel(db, kind, paper.dealId)} to. Add one and prepare it again.`,
      us: `Brand ${brand.name} has no signatory. Set a name and email under Settings → Workspace, on the brand, and prepare it again.`,
    },
  });
  if (!planned.ok) return { error: planned.error };
  return {
    request: {
      body: planned.plan.body,
      templateFields: planned.plan.templateFields as Record<string, string>,
      sent: planned.plan.sent as Record<string, string>,
      counterpartyRole: map.roles.counterparty!,
    },
    subjectOutcome,
  };
}

/**
 * Corsac cannot change a box on a draft, so the draft is drawn again with the new line and the old one
 * deleted. Only while it is a draft: a sent document is the instrument, and is never replaced.
 */
export async function redrawPaperSubject(
  db: DbOrTx,
  input: { dealId: string; kind: CorsacPaperKind; subject: string; actorUserId: string },
  now = new Date(),
): Promise<{ ok: true; notice?: string } | { ok: false; error: string }> {
  const label = await paperKindLabel(db, input.kind, input.dealId);
  const line = input.subject.replace(/\s+/g, " ").trim();
  if (!line) return { ok: false, error: "Write the line first." };
  if (line.length > MAX_SUBJECT_CHARS) return { ok: false, error: `Keep it to one sentence; ${MAX_SUBJECT_CHARS} characters at most.` };
  if (!features.corsacPaper()) return { ok: false, error: reasonText("not_configured") };

  const [paper] = await db
    .select()
    .from(dealPapers)
    .where(and(eq(dealPapers.dealId, input.dealId), eq(dealPapers.kind, input.kind)))
    .limit(1);
  if (!paper || paper.status !== "draft" || !paper.corsacDocumentId || !paper.request || !paper.templateId) {
    return { ok: false, error: `Only an unsent ${label} draft can be rewritten.` };
  }
  const current = await getDocument(paper.corsacDocumentId);
  if (!current.ok) return { ok: false, error: reasonText(current.reason, current.detail) };
  if (current.value.status !== "draft") {
    return { ok: false, error: `The ${label} is no longer a draft in Corsac; it cannot be rewritten.` };
  }
  const template = await getTemplate(paper.templateId);
  if (!template.ok) return { ok: false, error: reasonText(template.reason, template.detail, paper.templateId) };

  const fact = subjectFactOf(fieldMapFor((await getSettings(db)).paperFields, paper.templateId));
  const fieldId = paper.request.templateFields[fact];
  const field = template.value.fields.find((f) => f.id === fieldId);
  if (!fieldId || !field) return { ok: false, error: `This ${label}'s template has no ${fact} box to write into.` };
  // The signed document prints this box on one line and cuts off the rest.
  const capacity = Math.min(MAX_SUBJECT_CHARS, boxCapacity(field));
  if (line.length > capacity) {
    return { ok: false, error: `That line is ${line.length} characters; the ${label}'s ${fact} box prints ${capacity}. Shorten it.` };
  }
  const attempt = paper.attempt + 1;
  const request: PaperRequest = {
    ...paper.request,
    body: { ...paper.request.body, prefill: { ...paper.request.body.prefill, [fieldId]: { value: line, readOnly: false } } },
    sent: { ...paper.request.sent, [fact]: line },
  };
  const created = await createFromTemplate(
    paper.templateId,
    { ...request.body, source: { app: "fennec", kind: "deal", id: paper.dealId } },
    paperJobKey(paper.dealId, input.kind, attempt),
  );
  if (!created.ok) return { ok: false, error: reasonText(created.reason, created.detail, paper.templateId) };

  // The new draft first, then the old one removed: a failure between leaves an extra unsent draft, never a
  // deal with none.
  const previous = paper.corsacDocumentId;
  await db
    .update(dealPapers)
    .set({ attempt, request, subjectOverride: line, updatedAt: now })
    .where(and(eq(dealPapers.id, paper.id), eq(dealPapers.status, "draft")));
  const recorded = await recordDraft(db, { ...paper, attempt }, template.value, created.value, request, now, "edited", "draft");
  if (!recorded) return { ok: false, error: `The ${label} changed while it was being redrawn. Reload the deal.` };
  await writeAudit(db, {
    actorUserId: input.actorUserId,
    action: "paper.subject_edited",
    entityType: "deal",
    entityId: paper.dealId,
    before: { subject: paper.subjectOverride ?? paper.subject, corsacDocumentId: previous },
    after: { subject: line, corsacDocumentId: created.value.id },
  });
  const removed = await deleteDraft(previous);
  return removed.ok || removed.reason === "not_found"
    ? { ok: true }
    : { ok: true, notice: `Redrawn, but the old draft could not be removed from Corsac (${removed.reason}). Delete it there.` };
}
