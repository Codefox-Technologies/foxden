import { boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { AnswerValue } from "@codefoxai/pampas-core";
import { forms, formVersions } from "./forms";

export interface ResponseMeta { deviceClass?: "mobile" | "desktop" | "tablet"; startedAt?: string; submittedAt?: string; durationMs?: number; ipHash?: string; ip?: string; ipExpiresAt?: string; resumeEmails?: number;
  /** The Growth context a draft was made with, verified on the server (`lib/growth/context.ts`): never read by a screen, export or other destination. */
  growth?: { id: string; skip: string[]; fields: string[] };
}

export const responses = pgTable("responses", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  versionId: text("version_id").notNull().references(() => formVersions.id),
  recipientId: text("recipient_id"),
  status: text("status").notNull().default("draft"),
  resumeTokenHash: text("resume_token_hash").notNull().unique(),
  rightsTokenHash: text("rights_token_hash").unique(),
  verifiedEmail: text("verified_email"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  hidden: jsonb("hidden").$type<Record<string, string>>().notNull().default({}),
  utm: jsonb("utm").$type<Record<string, string>>().notNull().default({}),
  meta: jsonb("meta").$type<ResponseMeta>().notNull().default({}),
  currentPage: text("current_page"),
  suspectedSpam: boolean("suspected_spam").notNull().default(false),
  spamReasons: text("spam_reasons").array().notNull().default([]),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  testMode: boolean("test_mode").notNull().default(false),
  rightsRotation: integer("rights_rotation").notNull().default(0), // appended by 0005
}, (t) => [index("responses_form_status_idx").on(t.formId, t.status, t.submittedAt), index("responses_status_updated_idx").on(t.status, t.updatedAt)]);

export const answers = pgTable("answers", {
  id: text("id").primaryKey(),
  responseId: text("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  versionId: text("version_id").notNull().references(() => formVersions.id),
  fieldId: text("field_id").notNull(),
  fieldKey: text("field_key").notNull(),
  value: jsonb("value").$type<AnswerValue>(),
  text: text("text"),
}, (t) => [uniqueIndex("answers_response_field_uq").on(t.responseId, t.fieldId), index("answers_form_key_idx").on(t.formId, t.fieldKey)]);

export const files = pgTable("files", {
  id: text("id").primaryKey(),
  responseId: text("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  declaredMime: text("declared_mime").notNull(),
  sniffedMime: text("sniffed_mime"),
  scanStatus: text("scan_status").notNull().default("skipped"),
  retentionAt: timestamp("retention_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  purgedAt: timestamp("purged_at", { withTimezone: true }), // appended by 0004
  processedAt: timestamp("processed_at", { withTimezone: true }), // appended by 0004
}, (t) => [index("files_response_idx").on(t.responseId)]);

export const responseRevisions = pgTable("response_revisions", {
  id: text("id").primaryKey(),
  responseId: text("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  answers: jsonb("answers").$type<{ fieldId: string; fieldKey: string; value: AnswerValue }[]>().notNull(), // prior answers
  editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("response_revisions_response_idx").on(t.responseId)]);

export type ResponseRevision = typeof responseRevisions.$inferSelect;

export const uploadSessions = pgTable("upload_sessions", {
  id: text("id").primaryKey(),
  responseId: text("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull(),
  name: text("name").notNull(),
  declaredMime: text("declared_mime").notNull(),
  declaredSize: integer("declared_size").notNull(),
  receivedBytes: integer("received_bytes").notNull().default(0),
  nextPart: integer("next_part").notNull().default(0),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** "Sign on my phone": one short-lived capability to deliver one PNG proposal (migration 0012). */
export const signatureHandoffs = pgTable("signature_handoffs", {
  id: text("id").primaryKey(),
  responseId: text("response_id").notNull().references(() => responses.id, { onDelete: "cascade" }),
  fieldId: text("field_id").notNull(),
  pairCode: text("pair_code").notNull().unique(),
  state: text("state").notNull().default("pending"),
  png: bytea("png"),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  failedResolves: integer("failed_resolves").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("signature_handoffs_response_idx").on(t.responseId)]);
