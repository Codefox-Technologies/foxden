import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { activities, contacts, deals } from "./crm";
import { callDirection } from "./enums";

/**
 * VoIP call log, mirrored by a `call` activity (`activityId`). A call moves its person's lead forward and
 * never a deal stage (`leads/outreach.ts`). All links are `set null` on delete, so a removed contact or
 * deal never erases a dial from the counts. The raw provider body is kept whole in `payload`; only fields
 * we query or display are typed columns.
 */
export const calls = pgTable(
  "calls",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull().default("cloudtalk"),
    // The idempotency key (unique with provider).
    providerCallId: text("provider_call_id").notNull(),
    direction: callDirection("direction").notNull(),
    // CloudTalk dialer campaign name. Null on non-campaign and non-CloudTalk calls.
    campaign: text("campaign"),
    // As the provider sent it (display and later relink).
    externalNumber: text("external_number"),
    // All nullable, set null on delete.
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    // The rep who owns the call (CloudTalk agent to user).
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    // The mirrored `call` activity, so timeline and metrics never drift.
    activityId: text("activity_id").references(() => activities.id, { onDelete: "set null" }),
    // Null = no outcome logged yet.
    outcome: text("outcome"),
    connected: boolean("connected").notNull().default(false),
    // A person chose the outcome (`updateCall`). Otherwise `call_connected` is only a pickup, judged by talk
    // time (`isConnectedCall`; migration 0193).
    outcomeByHand: boolean("outcome_by_hand").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    talkTimeSec: integer("talk_time_sec").notNull().default(0),
    // CloudTalk's AI notes, prioritized over the transcript.
    aiSummary: text("ai_summary"),
    aiNotes: text("ai_notes"),
    recordingUrl: text("recording_url"),
    transcriptUrl: text("transcript_url"),
    // Fetched by the job `call.fetch_transcript`. Null until fetched, or if the URL isn't text.
    transcript: text("transcript"),
    // From the job `call.extract_signals`, gated by CALL_SIGNAL_EXTRACTION. Null until extracted or when
    // disabled.
    aiSignals: jsonb("ai_signals").$type<import("@/modules/calls/signals").CallSignals>(),
    // Raw provider body, lossless.
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("calls_provider_call_uq").on(t.provider, t.providerCallId),
    index("calls_owner_started_idx").on(t.ownerId, t.startedAt),
    index("calls_started_idx").on(t.startedAt),
    index("calls_outcome_idx").on(t.outcome),
    index("calls_contact_idx").on(t.contactId),
  ],
);

/**
 * Numbers nobody here may ring, whoever holds them (migration 0234 is normative): Cape's refusals, and
 * those of deleted people who were marked (0235). Read and written only by
 * `modules/calls/blocked-numbers.ts`.
 */
export const doNotCallNumbers = pgTable("do_not_call_numbers", {
  e164: text("e164").primaryKey(),
  source: text("source").notNull(),
  sourceRef: text("source_ref").notNull(),
  reason: text("reason"),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
  liftedAt: timestamp("lifted_at", { withTimezone: true }),
  liftedBy: text("lifted_by").references(() => users.id, { onDelete: "set null" }),
});

/**
 * A no said about one of Cape's clients (migration 0235 is normative): about a number, or about a person.
 * It stops that client's calls in Cape and nobody else's. Read and written only by
 * `modules/calls/blocked-numbers.ts`.
 */
export const clientRefusals = pgTable("client_refusals", {
  id: text("id").primaryKey(),
  refusalId: text("refusal_id").notNull(),
  clientId: text("client_id").notNull(),
  clientName: text("client_name").notNull(),
  e164: text("e164"),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
  refusedAt: timestamp("refused_at", { withTimezone: true }).notNull().defaultNow(),
  liftedAt: timestamp("lifted_at", { withTimezone: true }),
  liftedBy: text("lifted_by").references(() => users.id, { onDelete: "set null" }),
});

/**
 * A data provider's "do not call" on a number (migration 0236 is normative), until somebody who can manage
 * Fennec allows calls. Read and written only by `modules/calls/blocked-numbers.ts`.
 */
export const providerCallFlags = pgTable("provider_call_flags", {
  number: text("number").primaryKey(),
  provider: text("provider").notNull(),
  contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  flaggedAt: timestamp("flagged_at", { withTimezone: true }).notNull().defaultNow(),
  allowedAt: timestamp("allowed_at", { withTimezone: true }),
  allowedBy: text("allowed_by").references(() => users.id, { onDelete: "set null" }),
});
