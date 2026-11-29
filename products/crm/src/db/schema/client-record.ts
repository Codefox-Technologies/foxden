import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { activities, companies, contacts, deals } from "./crm";

/**
 * The client's record beyond its people and deals (migration 0141;):
 * documents with versions and
 * sends, and the decisions people made. See the migration for why each
 * constraint exists; `modules/client-record` is the only writer.
 */

export const DOCUMENT_AUDIENCES = ["internal", "client"] as const;
export type DocumentAudience = (typeof DOCUMENT_AUDIENCES)[number];

export const DOCUMENT_STATUSES = ["draft", "approved", "sent", "received", "retired"] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const SEND_CHANNELS = ["email", "data_room", "messaging", "in_person", "other"] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

/** `global`: a decision that applies to every client, wherever it was recorded. */
export const DECISION_SCOPES = ["deal", "company", "global"] as const;
export type DecisionScope = (typeof DECISION_SCOPES)[number];

export const EXTRACTIONS = ["given", "pdf", "docx", "text", "none"] as const;
export type Extraction = (typeof EXTRACTIONS)[number];

/** What the arrival scan found: the kind of secret and its 1-based line, never the secret. */
export interface CredentialFinding {
  kind: string;
  line: number;
  /** Set when it was in the stored file rather than the version's text (text and a file sent together). */
  in?: "file";
}

export const documents = pgTable(
  "documents",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    kindInferred: boolean("kind_inferred").notNull().default(false),
    title: text("title").notNull(),
    audience: text("audience").$type<DocumentAudience>().notNull().default("internal"),
    confidential: boolean("confidential").notNull().default(false),
    status: text("status").$type<DocumentStatus>().notNull().default("draft"),
    approvedVersionId: text("approved_version_id").references((): AnyPgColumn => documentVersions.id, { onDelete: "set null" }),
    versionCount: integer("version_count").notNull().default(0),
    source: text("source"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Moved into the company's client space in Library (0216): its page, written with the time. */
    libraryPageId: text("library_page_id"),
    libraryPageUrl: text("library_page_url"),
    libraryMovedAt: timestamp("library_moved_at", { withTimezone: true }),
    /** Library refused the move (0216): its code and its sentence. The move skips it while set. */
    libraryRefusalCode: text("library_refusal_code"),
    libraryRefusal: text("library_refusal"),
  },
  (t) => [
    index("documents_company_idx").on(t.companyId, t.updatedAt.desc()),
    index("documents_deal_idx").on(t.dealId, t.updatedAt.desc()).where(sql`${t.dealId} IS NOT NULL`),
    uniqueIndex("documents_one_profile").on(t.companyId).where(sql`${t.kind} = 'profile' AND ${t.status} <> 'retired'`),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    contentType: text("content_type").notNull(),
    fileName: text("file_name"),
    storeKey: text("store_key"),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    extraction: text("extraction").$type<Extraction>().notNull(),
    /** The whole text, never cut; read it windowed (`substr`), never whole into a list. */
    text: text("text").notNull().default(""),
    textChars: integer("text_chars").generatedAlwaysAs(sql`char_length(text)`),
    /** The text stopped at the stored cap (`MAX_STORED_CHARS`); the file, when there is one, is whole. */
    textTruncated: boolean("text_truncated").notNull().default(false),
    /** Why there is less text than the file holds: it was cut, or it could not be read. */
    extractionNote: text("extraction_note"),
    credentialFindings: jsonb("credential_findings").$type<CredentialFinding[]>(),
    note: text("note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("document_versions_number_key").on(t.documentId, t.version)],
);

export const documentSends = pgTable(
  "document_sends",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    versionId: text("version_id")
      .notNull()
      .references(() => documentVersions.id, { onDelete: "cascade" }),
    channel: text("channel").$type<SendChannel>().notNull(),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    email: text("email"),
    recipient: text("recipient").notNull(),
    sentBy: text("sent_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    activityId: text("activity_id").references(() => activities.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("document_sends_document_idx").on(t.documentId, t.sentAt.desc()),
    index("document_sends_contact_idx").on(t.contactId).where(sql`${t.contactId} IS NOT NULL`),
  ],
);

export const decisions = pgTable(
  "decisions",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    scope: text("scope").$type<DecisionScope>().notNull(),
    topics: text("topics").array().notNull(),
    decision: text("decision").notNull(),
    reason: text("reason"),
    decidedByUserId: text("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
    decidedByName: text("decided_by_name").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
    source: text("source"),
    recordedBy: text("recorded_by").references(() => users.id, { onDelete: "set null" }),
    supersededBy: text("superseded_by").references((): AnyPgColumn => decisions.id, { onDelete: "set null" }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("decisions_company_idx").on(t.companyId, t.decidedAt.desc()),
    index("decisions_deal_idx").on(t.dealId, t.decidedAt.desc()).where(sql`${t.dealId} IS NOT NULL`),
    index("decisions_global_idx").on(t.decidedAt.desc()).where(sql`${t.scope} = 'global'`),
  ],
);
