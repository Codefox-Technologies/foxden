import { type AnyPgColumn, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { forms } from "./forms";
import { responses } from "./responses";
import { users } from "./auth";

export type DestinationConfig =
  | { type: "email_notify"; to: string[]; subject?: string; replyToFieldId?: string }
  | { type: "auto_reply"; emailFieldId: string; includeAnswers: boolean; includeRightsLink: boolean }
  | { type: "webhook"; url: string; events: string[]; secretEnc: string; profile: "den" | "standard" }
  /** `onlyWhenAsked`: a response becomes a lead when a person presses Make a lead on it (`leads.ts`), never by itself. */
  | { type: "fennec"; mapping: Record<string, string>; onlyWhenAsked?: boolean }
  /** A Growth form of kind pampas (`lib/destinations/growth.ts`): each response a sign-up there, with the agreement's words. */
  | {
      type: "growth";
      growthFormKey: string;
      emailFieldId: string;
      consentFieldId: string;
      /** Growth contact fields to the field ids that answer them: the names and company, and `attr:<key>` for a Growth attribute. */
      mapping?: { first_name?: string; last_name?: string; company?: string; [attribute: `attr:${string}`]: string | undefined };
      /** A multi_select that lets the person choose topics: its option ids to Growth's topic ids (an option id cannot always be one). */
      topics?: { fieldId: string; map: Record<string, string> };
    }
  /** A Growth survey of kind pampas (`lib/destinations/growth-survey.ts`): this form is a longer survey there, each response an answer. */
  | { type: "growth_survey"; growthSurveyKey: string }
  /**
   * A Sechura board. `connectedBy` is the address of the person who connected it; Sechura checks for every response
   * that they can still add records. `mapping` is board field key to this form's field key, and `titleFieldKey` the
   * field that names the record.
   */
  | { type: "sechura"; boardId: string; boardName: string; connectedBy: string; titleFieldKey?: string; mapping: Record<string, string> }
  ;

export const destinations = pgTable("destinations", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  config: jsonb("config").$type<DestinationConfig>().notNull().default({} as DestinationConfig),
  frequency: text("frequency").notNull().default("immediate"),
  enabled: boolean("enabled").notNull().default(true),
  disabledReason: text("disabled_reason"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  lastDigestAt: timestamp("last_digest_at", { withTimezone: true }), // appended by 0006
});

export const deliveries = pgTable("deliveries", {
  id: text("id").primaryKey(),
  destinationId: text("destination_id").notNull().references(() => destinations.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  responseId: text("response_id").references(() => responses.id, { onDelete: "cascade" }),
  recipientId: text("recipient_id"),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastStatusCode: integer("last_status_code"),
  lastError: text("last_error"),
  payloadHash: text("payload_hash"),
  replayOf: text("replay_of").references((): AnyPgColumn => deliveries.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("deliveries_destination_idx").on(t.destinationId, t.createdAt)]);

export const deliveryAttempts = pgTable("delivery_attempts", {
  id: text("id").primaryKey(),
  deliveryId: text("delivery_id").notNull().references(() => deliveries.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  statusCode: integer("status_code"),
  durationMs: integer("duration_ms"),
  requestHeaders: jsonb("request_headers").$type<Record<string, string>>(),
  responseHeaders: jsonb("response_headers").$type<Record<string, string>>(),
  responseBody: text("response_body"),
  error: text("error"),
});

export const pairings = pgTable("pairings", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'fennec' (one row per kind — pairings_kind_uq)
  baseUrl: text("base_url").notNull(),
  secretEnc: text("secret_enc").notNull(), // secretbox under APP_SECRET
  pairedBy: text("paired_by").references(() => users.id, { onDelete: "set null" }),
  pairedAt: timestamp("paired_at", { withTimezone: true }).notNull().defaultNow(),
  lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
}, (t) => [uniqueIndex("pairings_kind_uq").on(t.kind)]);

export type Pairing = typeof pairings.$inferSelect;

export const exports = pgTable("exports", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  storageKey: text("storage_key"),
  status: text("status").notNull().default("pending"),
  requestedBy: text("requested_by").references(() => users.id),
  retentionAt: timestamp("retention_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
