import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { contacts } from "./audience";
import { journeyEnrolments, journeys } from "./journeys";

// Mirrors the destinations' migrations: change both together.

export type DestinationKind = "slack" | "teams" | "webhook";
export type DestinationState = "on" | "off" | "failing";
/** The table's check names each value. */
export type DestinationSource = "test" | "alert" | "journey" | "event" | "report" | "website_alert" | "survey" | "signup" | "watching";
export type DestinationPostState = "queued" | "sending" | "posted" | "failed" | "dropped";

export const destinations = pgTable(
  "destinations",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().$type<DestinationKind>(),
    name: text("name").notNull(),
    addressSealed: text("address_sealed").notNull(),
    addressHint: text("address_hint").notNull(),
    secretSealed: text("secret_sealed"),
    secretHint: text("secret_hint"),
    state: text("state").notNull().default("on").$type<DestinationState>(),
    lastPostedAt: timestamp("last_posted_at", { withTimezone: true }),
    lastError: text("last_error"),
    failingSince: timestamp("failing_since", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    carriesEmail: boolean("carries_email").notNull().default(true),
    carriesEmailBy: text("carries_email_by").references(() => users.id, { onDelete: "set null" }),
    carriesEmailAt: timestamp("carries_email_at", { withTimezone: true }),
    eventDailyCap: integer("event_daily_cap").notNull().default(50_000),
  },
  (t) => [index("destinations_list_idx").on(t.createdAt, t.id)],
);

export const destinationPosts = pgTable(
  "destination_posts",
  {
    id: text("id").primaryKey(),
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    source: text("source").notNull().$type<DestinationSource>(),
    eventType: text("event_type").notNull(),
    summary: text("summary").notNull(),
    body: text("body"),
    /** Empty for any other post. */
    alertIds: text("alert_ids").array().notNull().default(sql`'{}'::text[]`),
    state: text("state").notNull().default("queued").$type<DestinationPostState>(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    status: integer("status"),
    reason: text("reason"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // A journey's Webhook step, for one pass of one contact at one step.
    journeyId: text("journey_id").references(() => journeys.id),
    stepId: text("step_id"),
    enrolmentId: text("enrolment_id").references(() => journeyEnrolments.id),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    // So an event is queued once per destination.
    eventRef: text("event_ref"),
  },
  (t) => [
    uniqueIndex("destination_posts_journey_once").on(t.enrolmentId, t.stepId).where(sql`enrolment_id IS NOT NULL`),
    uniqueIndex("destination_posts_event_once").on(t.destinationId, t.eventRef).where(sql`event_ref IS NOT NULL`),
    index("destination_posts_journey_step_idx").on(t.journeyId, t.stepId, t.createdAt.desc()).where(sql`journey_id IS NOT NULL`),
    index("destination_posts_due_idx").on(t.destinationId, t.nextAt).where(sql`state IN ('queued', 'sending')`),
    index("destination_posts_recent_idx").on(t.destinationId, t.createdAt.desc()),
    index("destination_posts_created_idx").on(t.createdAt),
    index("destination_posts_event_day_idx").on(t.destinationId, t.createdAt).where(sql`source = 'event'`),
  ],
);
