import { and, asc, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { FennecDealDocument } from "@codefox/shared/contracts/library-fennec.ts";
import type { DbOrTx } from "@/db/client";
import { contacts, dealPapers, deals, pipelineMilestones, type PaperEvidence, type PaperKind, type PaperStatus, QUOTE_KIND } from "@/db/schema";
import { dealSteps } from "@/modules/milestones/pipeline-steps";
import { paperSteps } from "@/modules/milestones/steps";
import { dealPaperKinds } from "./kinds";
import { recheckPaper } from "./send";
import { corsacDocumentUrl } from "@/modules/integrations/corsac/client";
import { getSettings } from "@/modules/settings/registry";

/**
 * A deal's paper as the card and the MCP tool read it — from Fennec's own
 * record, so a rep who never opens Corsac can still read the purpose line and
 * what it was drawn from, and the page never waits on another product.
 */
export interface DealPaperRow {
  id: string;
  dealId: string;
  dealTitle: string;
  kind: PaperKind;
  status: PaperStatus;
  attempt: number;
  error: string | null;
  templateId: string | null;
  corsacDocumentId: string | null;
  /** Where a person opens the draft. Null until there is one. */
  corsacUrl: string | null;
  proposalId: string | null;
  taskId: string | null;
  /** Who the draft was bound to at preparation. */
  contactId: string | null;
  prefill: Record<string, string>;
  subject: string | null;
  subjectConfidence: "high" | "low" | null;
  subjectEvidence: PaperEvidence[];
  subjectSources: string[];
  subjectVersion: string | null;
  sentSubject: string | null;
  /** The line a rep wrote on the deal page, if any. */
  subjectOverride: string | null;
  createdAt: Date;
  updatedAt: Date;
  preparedAt: Date | null;
  sentAt: Date | null;
  completedAt: Date | null;
  failedAt: Date | null;
}

function toRow(p: typeof dealPapers.$inferSelect, dealTitle: string): DealPaperRow {
  return {
    id: p.id,
    dealId: p.dealId,
    dealTitle,
    kind: p.kind,
    status: p.status,
    attempt: p.attempt,
    error: p.error,
    templateId: p.templateId,
    corsacDocumentId: p.corsacDocumentId,
    corsacUrl: p.corsacDocumentId ? corsacDocumentUrl(p.corsacDocumentId) : null,
    proposalId: p.proposalId,
    taskId: p.taskId,
    contactId: p.contactId,
    prefill: p.prefill,
    subject: p.subject,
    subjectConfidence: p.subjectConfidence ?? null,
    subjectEvidence: p.subjectEvidence ?? [],
    subjectSources: p.subjectSources ?? [],
    subjectVersion: p.subjectVersion,
    sentSubject: p.sentSubject,
    subjectOverride: p.subjectOverride,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    preparedAt: p.preparedAt,
    sentAt: p.sentAt,
    completedAt: p.completedAt,
    failedAt: p.failedAt,
  };
}

async function select(db: DbOrTx, where: SQL | undefined, limit: number, offset = 0): Promise<DealPaperRow[]> {
  const rows = await db
    .select({ paper: dealPapers, dealTitle: deals.title })
    .from(dealPapers)
    .innerJoin(deals, eq(deals.id, dealPapers.dealId))
    .where(where)
    .orderBy(desc(dealPapers.createdAt), desc(dealPapers.id))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => toRow(r.paper, r.dealTitle));
}

/** In the order its pipeline lists the kinds (DEAL-01), then the quote shell: the order the deal meets them. */
export async function listDealPapers(db: DbOrTx, dealId: string): Promise<DealPaperRow[]> {
  const [rows, kinds] = await Promise.all([select(db, eq(dealPapers.dealId, dealId), 10), dealPaperKinds(db, dealId)]);
  // A kind taken off the list since sits after the listed ones, and the quote last.
  const order = (kind: string) => {
    const at = kinds.findIndex((k) => k.key === kind);
    return kind === QUOTE_KIND ? kinds.length + 1 : at < 0 ? kinds.length : at;
  };
  return rows.sort((a, b) => order(a.kind) - order(b.kind));
}

interface PaperMeasures {
  byStatus: Partial<Record<PaperStatus, number>>;
  /** Drafts older than the stale line (`paper_stale_days`, 14 by default) that nobody sent — the honest failure signal. */
  preparedNeverSent: number;
  /** Of the papers sent with a drawn subject line, how many were edited first — the quality signal for the extraction. */
  subjectEditedBeforeSend: { edited: number; of: number };
  /** Median days from the stage (the row) to Send, and to signature. */
  medianDaysToSend: number | null;
  medianDaysToSign: number | null;
}

const DAY_MS = 24 * 60 * 60_000;

/** A drawn draft nobody sent for `staleDays` (`paper_stale_days`, the configuration plan's Day 8): the card's Stale and the measure. */
export function isStaleDraft(r: Pick<DealPaperRow, "kind" | "status" | "preparedAt">, staleDays: number, now = new Date()): boolean {
  return r.kind !== QUOTE_KIND && r.status === "draft" && r.preparedAt !== null && now.getTime() - r.preparedAt.getTime() > staleDays * DAY_MS;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value * 10) / 10;
}

/**
 * The play's four measures, computed from rows this feature already writes —
 * no analytics build, no new event. The clock starts at the row, which is
 * written when the deal enters the stage.
 */
export function measurePapers(rows: DealPaperRow[], now = new Date(), staleDays = 14): PaperMeasures {
  const byStatus: PaperMeasures["byStatus"] = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const sentWithSubject = rows.filter((r) => r.sentAt && r.subject && r.sentSubject !== null);
  return {
    byStatus,
    preparedNeverSent: rows.filter((r) => isStaleDraft(r, staleDays, now)).length,
    subjectEditedBeforeSend: {
      edited: sentWithSubject.filter((r) => r.sentSubject!.trim() !== r.subject!.trim()).length,
      of: sentWithSubject.length,
    },
    medianDaysToSend: median(
      rows.filter((r) => r.kind !== "quote" && r.sentAt).map((r) => (r.sentAt!.getTime() - r.createdAt.getTime()) / DAY_MS),
    ),
    medianDaysToSign: median(
      rows
        .filter((r) => r.kind !== "quote" && r.completedAt)
        .map((r) => (r.completedAt!.getTime() - r.createdAt.getTime()) / DAY_MS),
    ),
  };
}

/** Every deal's paper, newest first, with the measures over what was returned. */
export async function listPapers(
  db: DbOrTx,
  filter: { dealId?: string; kind?: PaperKind; status?: PaperStatus[]; limit?: number; offset?: number } = {},
  now = new Date(),
): Promise<{ papers: DealPaperRow[]; measures: PaperMeasures }> {
  const conditions = [
    filter.dealId ? eq(dealPapers.dealId, filter.dealId) : undefined,
    filter.kind ? eq(dealPapers.kind, filter.kind) : undefined,
    filter.status?.length ? inArray(dealPapers.status, filter.status) : undefined,
  ].filter((c): c is SQL => c !== undefined);
  const papers = await select(db, conditions.length ? and(...conditions) : undefined, Math.min(filter.limit ?? 200, 500), filter.offset ?? 0);
  return { papers, measures: measurePapers(papers, now, (await getSettings(db)).paperStaleDays) };
}

/**
 * A deal's own document of one kind, as a Library room's gate asks about it (phase 2's deal rooms): signed
 * however Fennec recorded it. Either a completed paper of that kind, or a live `<kind>_signed` milestone
 * where the deal's pipeline lists that step (a document signed on the client's paper and marked by hand).
 * A voided paper is not signed, and a milestone row its paper proved stops counting once that paper is no
 * longer completed; a voided milestone is not signed either. A pipeline that does not list the step falls
 * back to the paper's own state, and says so (`milestoneListed`).
 *
 * Fennec's own copy of a paper can be stale (a void Corsac sent that never arrived), so a paper a void can
 * still change is asked about in Corsac first (`recheckPaper`), and `checked` says whether Corsac answered.
 */
export async function dealDocumentState(db: DbOrTx, dealId: string, kind: string, now = new Date()): Promise<FennecDealDocument | null> {
  const [deal] = await db.select({ id: deals.id }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) return null;
  const [kinds, steps] = await Promise.all([dealPaperKinds(db, dealId), dealSteps(db, dealId)]);
  const kindRow = kinds.find((k) => k.key === kind) ?? null;
  const signedStep = paperSteps(kind).signed;
  const milestoneListed = steps.some((s) => s.key === signedStep);

  const latest = async () =>
    (await db.select().from(dealPapers).where(and(eq(dealPapers.dealId, dealId), eq(dealPapers.kind, kind))).orderBy(desc(dealPapers.createdAt)).limit(1))[0] ?? null;
  let paper = await latest();
  let checked: FennecDealDocument["checked"] = "own_copy";
  let counterparty: { name: string; email: string } | null = null;
  if (paper?.corsacDocumentId && (paper.status === "sent" || paper.status === "completed")) {
    const r = await recheckPaper(db, paper, now);
    if (r.checked) {
      checked = "corsac";
      const them = r.doc?.recipients.find((x) => x.id === paper!.counterpartyRecipientId);
      if (them?.email) counterparty = { name: them.name || them.email, email: them.email };
      paper = await latest();
    }
  }
  const paperSigned = paper?.status === "completed";

  let milestone: { id: string; happenedAt: Date } | null = null;
  if (milestoneListed) {
    const rows = await db
      .select({ id: pipelineMilestones.id, happenedAt: pipelineMilestones.happenedAt, proof: pipelineMilestones.proof, proofRef: pipelineMilestones.proofRef })
      .from(pipelineMilestones)
      .where(and(eq(pipelineMilestones.dealId, dealId), eq(pipelineMilestones.step, signedStep), isNull(pipelineMilestones.voidedAt)))
      .orderBy(asc(pipelineMilestones.happenedAt));
    const proofs = rows.filter((r) => r.proof === "nda_paper" && r.proofRef).map((r) => r.proofRef!);
    const papers = proofs.length ? await db.select({ id: dealPapers.id, status: dealPapers.status }).from(dealPapers).where(inArray(dealPapers.id, proofs)) : [];
    const completed = new Set(papers.filter((p) => p.status === "completed").map((p) => p.id));
    milestone = rows.find((r) => r.proof !== "nda_paper" || (r.proofRef !== null && completed.has(r.proofRef))) ?? null;
  }

  let signatory: FennecDealDocument["signatory"] = null;
  if (paper?.contactId) {
    const [c] = await db.select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, paper.contactId)).limit(1);
    if (c) signatory = { name: [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || (c.email ?? "the signatory"), email: c.email ?? counterparty?.email ?? null };
  }
  signatory ??= counterparty;

  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  return {
    kind: kindRow ? { key: kindRow.key, label: kindRow.label } : null,
    signedStep,
    milestoneListed,
    signed: paperSigned || milestone !== null,
    how: paperSigned ? "paper" : milestone ? "milestone" : null,
    at: paperSigned ? iso(paper!.completedAt ?? paper!.updatedAt) : iso(milestone?.happenedAt),
    ref: paperSigned ? paper!.id : (milestone?.id ?? null),
    paper: paper ? { id: paper.id, status: paper.status, sentAt: iso(paper.sentAt), completedAt: iso(paper.completedAt) } : null,
    signatory,
    checked,
  };
}
