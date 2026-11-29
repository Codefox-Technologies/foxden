import { index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { documents, fields, recipients } from "./documents";

/**
 * A signature a counterparty asked us to remember, keyed by a peppered digest
 * of their mailbox rather than the address itself (migration 0011 carries the
 * reasoning and the GDPR position). Rows are created only from a ceremony
 * that proved the mailbox (`mailboxProof`, lib/ceremony/state.ts: an emailed
 * code, or the signer's own signed-in account), and only with explicit consent.
 */
export const signatureIdentities = pgTable(
  "signature_identities",
  {
    id: text("id").primaryKey(),
    // hmac-sha256(APP_SECRET, lower(trim(email))). Never the address.
    subjectDigest: text("subject_digest").notNull(),
    /** One mark of each kind per mailbox (0041). */
    kind: text("kind").notNull().default("signature").$type<"signature" | "initials">(),
    imageKey: text("image_key").notNull(),
    imageSha256: text("image_sha256").notNull(),
    adoptMode: text("adopt_mode").notNull(), // 'type' | 'draw' | 'upload' (0041)
    consentTextVersion: integer("consent_text_version").notNull(),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    // Null once the originating document is erased; kept only so a person can
    // be told where the mark we hold for them came from.
    originDocumentId: text("origin_document_id"),
    originRecipientId: text("origin_recipient_id"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull(),
    useCount: integer("use_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("signature_identities_subject_kind_uq").on(t.subjectDigest, t.kind),
    index("signature_identities_last_used_idx").on(t.lastUsedAt),
  ],
);

/**
 * One "sign on your phone" handoff. A CAPABILITY row, and a weak one by
 * design: the QR is public the instant it is drawn, so a resolved handoff can
 * do exactly one thing — upload one PNG for one field — and the ink it carries
 * is a PROPOSAL until the human in the verified desktop session accepts it.
 * Migration 0012 carries the full reasoning.
 */
export const signatureHandoffs = pgTable(
  "signature_handoffs",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
    recipientId: text("recipient_id").notNull().references(() => recipients.id, { onDelete: "cascade" }),
    fieldId: text("field_id").notNull().references(() => fields.id, { onDelete: "cascade" }),
    pairCode: text("pair_code").notNull().unique(),
    state: text("state").notNull().default("pending"), // pending|captured|consumed|discarded
    signatureKey: text("signature_key"),
    pngSha256: text("png_sha256"),
    /** The phone's own clock — the chain otherwise records when the DESKTOP committed. */
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    /** Self-reported by the phone. A CLAIM, never an event actor. */
    capturedIp: text("captured_ip"),
    capturedUserAgent: text("captured_user_agent"),
    /** Durable, unlike the in-process rate limiter. At the cap the row dies. */
    failedResolves: integer("failed_resolves").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("signature_handoffs_recipient_idx").on(t.recipientId),
    index("signature_handoffs_expiry_idx").on(t.expiresAt),
  ],
);
