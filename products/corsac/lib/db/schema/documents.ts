import { boolean, doublePrecision, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

// Partial indexes (documents_pending_idx, documents_draft_idx) live in
// lib/db/migrations/0001_init.sql only — drizzle tables carry plain indexes.
export const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'document' | 'template'
  title: text("title").notNull(),
  ownerId: text("owner_id").references(() => users.id),
  // The sharing ladder (migration 0015). Text, not an enum, and constrained by
  // a CHECK rather than a pg type — see the migration for why. Values are the
  // `Visibility` union from @codefox/shared/access; nothing here re-declares
  // them, and `lib/documents/visibility.ts` is the only writer.
  visibility: text("visibility").notNull().default("admins"),
  sourceFileKey: text("source_file_key"),
  sourceFilename: text("source_filename"),
  sourceSha256: text("source_sha256"),
  pageCount: integer("page_count"),
  ordering: text("ordering").notNull().default("parallel"), // 'parallel' | 'sequential'
  emailSubject: text("email_subject"),
  emailMessage: text("email_message"),
  otpRequired: boolean("otp_required").notNull().default(false),
  testMode: boolean("test_mode").notNull().default(false),
  // "Signers may delegate" (0028): a signer who has not started may hand their
  // part to someone else. Sender's choice at send time; off by default.
  signersMayDelegate: boolean("signers_may_delegate").notNull().default(false),
  distribution: text("distribution").notNull().default("email"), // 'email' | 'direct_link'
  directLinkSlug: text("direct_link_slug").unique(), // templates only
  consentTextVersion: integer("consent_text_version").notNull().default(1),
  finishTextVersion: integer("finish_text_version").notNull().default(1),
  verificationToken: text("verification_token").unique(), // plaintext capability, like signing tokens
  // "Anyone with the link can view" (0019). Plaintext capability like the
  // verification token, but revocable (null the column) and optionally expiring.
  // null = no live link. Liveness is decided by isLinkLive from @codefox/shared/access.
  linkToken: text("link_token").unique(),
  linkExpiresAt: timestamp("link_expires_at", { withTimezone: true }),
  certificateFileKey: text("certificate_file_key"),
  templateId: text("template_id"), // instantiated-from, informational
  // The Vulpes Library page the signed copy was filed as (migration 0044). Only the id: the link is built from
  // the configured Library origin (`lib/library/links.ts`). Null until Library takes a filing.
  libraryPageId: text("library_page_id"),
  // The record in another suite app this document was made for (migration 0045), e.g. fennec / deal / <deal id>.
  // Informational: the link back is built from the configured origin (`lib/library/links.ts`). All null when none.
  sourceApp: text("source_app"),
  sourceKind: text("source_kind"),
  sourceId: text("source_id"),
  // The bulk send this document came from, and its row in it (migration 0030).
  // The FK to bulk_batches lives in the migration only: the batch table has its
  // own schema file, as with the other late additions here.
  bulkBatchId: text("bulk_batch_id"),
  bulkRow: integer("bulk_row"),
  reminderCadenceDays: integer("reminder_cadence_days"),
  reminderCap: integer("reminder_cap"), // max reminders per recipient; null = unlimited
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  // lifecycle timestamps (spec §4 precedence: voided > declined > completed > expired > pending > draft)
  sentAt: timestamp("sent_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }), // tombstone, spec §10
  // The Archive (0039): out of every list, back with Restore. Unlike the
  // tombstone it changes nothing a reader or signer sees.
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const recipients = pgTable(
  "recipients",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(), // 'signer' | 'approver' | 'viewer' | 'cc'
    orderIndex: integer("order_index"), // signers, approvers and viewers
    signingToken: text("signing_token").unique(), // signers, approvers, viewers; CC rows null (spec §5)
    authMethod: text("auth_method").notNull().default("email_link"), // 'email_link' | 'email_link_otp' | 'email_link_code'
    roleName: text("role_name"), // template placeholder label
    sentAt: timestamp("sent_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }), // first-touch GET, never human evidence
    viewedAt: timestamp("viewed_at", { withTimezone: true }), // human-verified render
    completedAt: timestamp("completed_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    declineReason: text("decline_reason"),
    reminderCount: integer("reminder_count").notNull().default(0),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
    // Display state for a signer's hand-over (0028); the evidence is the
    // `recipient_delegated` event.
    delegatedAt: timestamp("delegated_at", { withTimezone: true }),
    delegatedFrom: text("delegated_from"),
  },
  (t) => [index("recipients_document_idx").on(t.documentId)],
);

// The sender-chosen access code for a recipient whose authMethod is
// 'email_link_code' (0029): a keyed hash only, in a side table so it never
// travels with a recipient row to the browser or the API.
export const recipientAccessCodes = pgTable("recipient_access_codes", {
  recipientId: text("recipient_id")
    .primaryKey()
    .references(() => recipients.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

// Per-document share-by-email (0018) — orthogonal to the visibility ladder and
// distinct from recipients: a share is a READER (dashboard view + read), never
// a signer. The unique index on (document_id, lower(email)) is an EXPRESSION
// index and lives in the migration only; the drizzle table carries the plain
// email index for parity with sibling tables.
export const documentShares = pgTable(
  "document_shares",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("document_shares_email_idx").on(t.email)],
);

export const fields = pgTable(
  "fields",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    recipientId: text("recipient_id").notNull().references(() => recipients.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // signature|initials|date|name|email|text|checkbox|dropdown|radio
    page: integer("page").notNull(), // 1-based
    x: doublePrecision("x").notNull(), // fractions of page, top-left origin (spec §4)
    y: doublePrecision("y").notNull(),
    w: doublePrecision("w").notNull(),
    h: doublePrecision("h").notNull(),
    required: boolean("required").notNull().default(false),
    readOnly: boolean("read_only").notNull().default(false),
    label: text("label"),
    value: text("value"),
    // dropdown/radio only (0026): the allowed values, a JSON array of strings.
    options: jsonb("options").$type<string[]>(),
    signatureImageKey: text("signature_image_key"),
    insertedAt: timestamp("inserted_at", { withTimezone: true }),
    // NULL = placed by hand. Otherwise which of the three detect.ts sources
    // wrote it — lets Redetect clear only its own prior guesses.
    detectedSource: text("detected_source"),
  },
  (t) => [index("fields_document_idx").on(t.documentId)],
);

export const otpCodes = pgTable("otp_codes", {
  id: text("id").primaryKey(),
  subject: text("subject").notNull(), // signing token, or `dl:${slug}:${email}` (spec §4)
  codeHash: text("code_hash").notNull(),
  attemptCount: integer("attempt_count").notNull().default(0),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  sessionHash: text("session_hash"), // sha256 of the ceremony cookie that verified (0009); null on direct-link
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
