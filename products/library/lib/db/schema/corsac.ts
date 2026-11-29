import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Signing a document in Corsac (design §11.4, 0026_corsac_steps): each document a gate's
 * "sign a document in Corsac" step made, and whom it is for. What Corsac says of it is the step's state
 * (`gate_states`); each webhook delivery is kept once in `gate_events`. Mirrors 0026's columns
 * (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

/** Library's own part of a document's life; Corsac's word for it is the step's state. */
export type CorsacDocumentStatus = "preparing" | "sent" | "failed" | "superseded";

/** What a document asked of Corsac, worked out once when it was asked for (POST /templates/{id}/documents's body). */
export interface CorsacRequest {
  title: string;
  bindings: Array<{ roleName: string; name: string; email: string }>;
  prefill: Record<string, { value: string; readOnly: boolean }>;
  signersMayDelegate: boolean;
}

export const corsacDocuments = pgTable("corsac_documents", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id"),
  signatoryInviteeId: text("signatory_invitee_id"),
  signatoryName: text("signatory_name").notNull(),
  signatoryEmail: text("signatory_email").notNull(),
  nominatedBy: text("nominated_by"),
  status: text("status").notNull().$type<CorsacDocumentStatus>().default("preparing"),
  corsacDocumentId: text("corsac_document_id"),
  corsacRecipientId: text("corsac_recipient_id"),
  templateId: text("template_id").notNull(),
  request: jsonb("request").$type<CorsacRequest>().notNull(),
  testMode: boolean("test_mode").notNull().default(false),
  lastError: text("last_error"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  supersededAt: timestamp("superseded_at", { withTimezone: true }),
});
