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
 * VoIP call log (CloudTalk). Every completed call auto-logs here from the
 * CloudTalk webhook, alongside a mirrored `call` activity on the timeline
 * (`activityId` back-links it). This table is the metrics backbone for the
 * Manager "Call Activity" report.
 *
 * House rules: a call moves its person's lead forward and never a deal stage
 * (Bastian's PRD of 5 October: an outbound call is Outreach attempted, a
 * connected one Contacted; `leads/outreach.ts`). All links are `set null` on delete so a
 * removed contact/deal never erases a dial from the counts. The raw provider
 * body is kept losslessly in `payload`; only fields we query or display are
 * promoted to typed columns (AI sentiment/score/topics stay in `payload` until
 * a feature reads them).
 */
export const calls = pgTable(
  "calls",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull().default("cloudtalk"),
    // Provider's call/session id — the idempotency key (unique with provider).
    providerCallId: text("provider_call_id").notNull(),
    direction: callDirection("direction").notNull(),
    // CloudTalk dialer campaign name (dialer_data.campaign.name), for funnel
    // splits by campaign. Null on non-campaign / non-CloudTalk calls.
    campaign: text("campaign"),
    // Counterparty number as the provider sent it (display + later relink).
    externalNumber: text("external_number"),
    // Links — all nullable, set null on delete.
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "set null" }),
    // The rep who owns the call (CloudTalk agent → user).
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    // Back-link to the mirrored `call` activity so timeline + metrics never drift.
    activityId: text("activity_id").references(() => activities.id, { onDelete: "set null" }),
    // Disposition — null = "no outcome logged yet".
    outcome: text("outcome"),
    connected: boolean("connected").notNull().default(false),
    // A person chose the outcome: a call logged in Fennec, or an outcome somebody
    // changed (`updateCall`). Otherwise `call_connected` is only a pickup, judged
    // by talk time (`isConnectedCall`; migration 0193).
    outcomeByHand: boolean("outcome_by_hand").notNull().default(false),
    // Metrics
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    talkTimeSec: integer("talk_time_sec").notNull().default(0),
    // CloudTalk AI Conversation Intelligence — notes prioritized over transcript.
    aiSummary: text("ai_summary"),
    aiNotes: text("ai_notes"),
    recordingUrl: text("recording_url"),
    transcriptUrl: text("transcript_url"),
    // Full call transcript text, fetched from transcriptUrl by the outbox worker
    // (job `call.fetch_transcript`). Null until fetched / if the URL isn't text.
    transcript: text("transcript"),
    // Structured signals extracted from the transcript (job `call.extract_signals`,
    // gated by CALL_SIGNAL_EXTRACTION). Null until extracted / when disabled.
    aiSignals: jsonb("ai_signals").$type<import("@/modules/calls/signals").CallSignals>(),
    // Raw provider body, lossless.
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("calls_provider_call_uq").on(t.provider, t.providerCallId),
    // Per-rep + date-range filters (Manager view).
    index("calls_owner_started_idx").on(t.ownerId, t.startedAt),
    index("calls_started_idx").on(t.startedAt),
    index("calls_outcome_idx").on(t.outcome),
    index("calls_contact_idx").on(t.contactId),
  ],
);
