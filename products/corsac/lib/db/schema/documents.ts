import { boolean, doublePrecision, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

// The partial indexes (documents_pending_idx, documents_draft_idx) are in the migrations only.
export const documents = pgTable("documents", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'document' | 'template'
  title: text("title").notNull(),
  ownerId: text("owner_id").references(() => users.id),
  // The `Visibility` union from @codefox/shared/access, held by a CHECK. `lib/documents/visibility.ts` is the
  // only writer.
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
  // A signer who has not started may hand their part to someone else. The sender's choice; off by default.
  signersMayDelegate: boolean("signers_may_delegate").notNull().default(false),
  distribution: text("distribution").notNull().default("email"), // 'email' | 'direct_link'
  directLinkSlug: text("direct_link_slug").unique(), // templates only
  consentTextVersion: integer("consent_text_version").notNull().default(1),
  finishTextVersion: integer("finish_text_version").notNull().default(1),
  verificationToken: text("verification_token").unique(), // plaintext capability, like signing tokens
  // "Anyone with the link can view": a plaintext capability, revocable (null the column) and optionally
  // expiring. isLinkLive from @codefox/shared/access decides whether it is live.
  linkToken: text("link_token").unique(),
  linkExpiresAt: timestamp("link_expires_at", { withTimezone: true }),
  certificateFileKey: text("certificate_file_key"),
  templateId: text("template_id"), // instantiated-from, informational
  // Where the signed copy was filed. Only the id: the link is built from the configured origin
  // (`lib/library/links.ts`). Null until Library takes a filing.
  libraryPageId: text("library_page_id"),
  // The record this document was made for, e.g. fennec / deal / <deal id>. Informational: the link back is built
  // from the configured origin. All null when none.
  sourceApp: text("source_app"),
  sourceKind: text("source_kind"),
  sourceId: text("source_id"),
  // The FK to bulk_batches is in the migration only.
  bulkBatchId: text("bulk_batch_id"),
  bulkRow: integer("bulk_row"),
  reminderCadenceDays: integer("reminder_cadence_days"),
  reminderCap: integer("reminder_cap"), // max reminders per recipient; null = unlimited
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  // precedence: voided > declined > completed > expired > pending > draft
  sentAt: timestamp("sent_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }), // tombstone, spec §10
  // The Archive: out of every list, back with Restore. Unlike the tombstone it changes nothing a reader or
  // signer sees.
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
    signingToken: text("signing_token").unique(), // signers, approvers and viewers; null for CC
    authMethod: text("auth_method").notNull().default("email_link"), // 'email_link' | 'email_link_otp' | 'email_link_code'
    roleName: text("role_name"), // template placeholder label
    sentAt: timestamp("sent_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }), // first GET, never evidence that a person saw it
    viewedAt: timestamp("viewed_at", { withTimezone: true }), // a person saw the page rendered
    completedAt: timestamp("completed_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    declineReason: text("decline_reason"),
    reminderCount: integer("reminder_count").notNull().default(0),
    lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
    // Display state for a hand-over; the evidence is the `recipient_delegated` event.
    delegatedAt: timestamp("delegated_at", { withTimezone: true }),
    delegatedFrom: text("delegated_from"),
  },
  (t) => [index("recipients_document_idx").on(t.documentId)],
);

// A keyed hash only, in a side table so it never travels with a recipient row to the browser or the API.
export const recipientAccessCodes = pgTable("recipient_access_codes", {
  recipientId: text("recipient_id")
    .primaryKey()
    .references(() => recipients.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

// A share is a reader, never a signer. The unique index on (document_id, lower(email)) is an expression index,
// in the migration only.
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
    x: doublePrecision("x").notNull(), // fractions of the page, top-left origin
    y: doublePrecision("y").notNull(),
    w: doublePrecision("w").notNull(),
    h: doublePrecision("h").notNull(),
    required: boolean("required").notNull().default(false),
    readOnly: boolean("read_only").notNull().default(false),
    label: text("label"),
    value: text("value"),
    // Dropdown and radio only: the allowed values, a JSON array of strings.
    options: jsonb("options").$type<string[]>(),
    signatureImageKey: text("signature_image_key"),
    insertedAt: timestamp("inserted_at", { withTimezone: true }),
    // NULL = placed by hand. Otherwise the detect.ts source that wrote it, so Redetect clears only its own
    // guesses.
    detectedSource: text("detected_source"),
  },
  (t) => [index("fields_document_idx").on(t.documentId)],
);

export const otpCodes = pgTable("otp_codes", {
  id: text("id").primaryKey(),
  subject: text("subject").notNull(), // the signing token, or `dl:${slug}:${email}`
  codeHash: text("code_hash").notNull(),
  attemptCount: integer("attempt_count").notNull().default(0),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  sessionHash: text("session_hash"), // sha256 of the ceremony cookie that verified; null on direct links
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
