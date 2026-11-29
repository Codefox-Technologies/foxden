import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts, deals, proposals, tasks } from "./crm";

/**
 * What a deal's paper is: a kind its pipeline lists (`paper_kind:<pipelineId>`,
 * DEAL-01, migration 0171), or `quote`, the shell Gate 2 opens in Fennec itself.
 */
export const QUOTE_KIND = "quote";
export type PaperKind = string;
/** A kind drawn in Corsac: any of a pipeline's paper kinds. */
export type CorsacPaperKind = string;

export const PAPER_STATUSES = [
  "preparing",
  "draft",
  "sent",
  "completed",
  "declined",
  "voided",
  "expired",
  "discarded",
  "failed",
] as const;
export type PaperStatus = (typeof PAPER_STATUSES)[number];

/** The exact create body sent for one attempt — resent byte for byte on a retry (0081). */
export interface PaperRequest {
  body: {
    title?: string;
    bindings: Array<{ roleName: string; name: string; email: string }>;
    prefill?: Record<string, { value: string; readOnly?: boolean }>;
  };
  /** fact → TEMPLATE field id. */
  templateFields: Record<string, string>;
  /** fact → the value sent. */
  sent: Record<string, string>;
  /** The template role the counterparty was bound to. */
  counterpartyRole: string;
}

/** One piece of evidence the subject line was drawn from, verbatim. */
export interface PaperEvidence {
  quote: string;
  /** `call:<id>`, `meeting:<id>` or `lead:<id>` — where the quote was read. */
  source: string;
}

/**
 * The NDA, SOW and quote shell prepared for a deal at a stage (play 17).
 * Migration 0078 — see it for why each constraint exists.
 */
export const dealPapers = pgTable(
  "deal_papers",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    kind: text("kind").$type<PaperKind>().notNull(),
    status: text("status").$type<PaperStatus>().notNull().default("preparing"),
    templateId: text("template_id"),
    corsacDocumentId: text("corsac_document_id"),
    proposalId: text("proposal_id").references(() => proposals.id, { onDelete: "set null" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    /** Bumped by a deliberate re-prepare; part of every idempotency key, so a retry after a discard is a new request. */
    attempt: integer("attempt").notNull().default(1),
    /** fact → the value Fennec sent, at the moment of creation. */
    prefill: jsonb("prefill").$type<Record<string, string>>().notNull().default({}),
    /** fact → the DRAFT's field id (Corsac mints new ids on instantiate). */
    fieldIds: jsonb("field_ids").$type<Record<string, string>>().notNull().default({}),
    counterpartyRecipientId: text("counterparty_recipient_id"),
    subject: text("subject"),
    subjectConfidence: text("subject_confidence").$type<"high" | "low">(),
    subjectEvidence: jsonb("subject_evidence").$type<PaperEvidence[]>(),
    subjectSources: jsonb("subject_sources").$type<string[]>(),
    subjectVersion: text("subject_version"),
    sentSubject: text("sent_subject"),
    request: jsonb("request").$type<PaperRequest>(),
    /** The line a rep wrote on the deal page, which the draft was redrawn with. */
    subjectOverride: text("subject_override"),
    error: text("error"),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentBy: text("sent_by").references(() => users.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("deal_papers_deal_kind_key").on(t.dealId, t.kind),
    uniqueIndex("deal_papers_corsac_document_key")
      .on(t.corsacDocumentId)
      .where(sql`${t.corsacDocumentId} IS NOT NULL`),
    index("deal_papers_open_idx")
      .on(t.status)
      .where(sql`${t.status} IN ('preparing', 'draft', 'sent')`),
  ],
);
