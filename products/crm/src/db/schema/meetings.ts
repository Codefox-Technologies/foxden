import { type AnyPgColumn, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { companies, contacts, tasks } from "./crm";
import { leads } from "./leads";

/**
 * The Meetings box (migration 0095): one row per discovery meeting, with its
 * outcome and the next step chosen after a miss. The values and the rules
 * between them live in `modules/meetings`.
 */
export const discoveryMeetings = pgTable(
  "discovery_meetings",
  {
    id: text("id").primaryKey(),
    leadId: text("lead_id").references(() => leads.id, { onDelete: "set null" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    bookedAt: timestamp("booked_at", { withTimezone: true }).notNull(),
    googleEventId: text("google_event_id"),
    recallMeetingId: text("recall_meeting_id"),
    outcome: text("outcome").notNull().default("upcoming"),
    suggestedOutcome: text("suggested_outcome"),
    movedBy: text("moved_by"),
    nextStep: text("next_step"),
    rebookTaskId: text("rebook_task_id").references(() => tasks.id, { onDelete: "set null" }),
    rescheduledToId: text("rescheduled_to_id").references((): AnyPgColumn => discoveryMeetings.id, {
      onDelete: "set null",
    }),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("discovery_meetings_lead_idx").on(t.leadId),
    index("discovery_meetings_company_idx").on(t.companyId),
    index("discovery_meetings_scheduled_idx").on(t.scheduledAt),
    index("discovery_meetings_event_idx").on(t.googleEventId),
  ],
);

export type DiscoveryMeeting = typeof discoveryMeetings.$inferSelect;
