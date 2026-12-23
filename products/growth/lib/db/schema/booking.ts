import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { contacts } from "./audience";
import { campaigns } from "./campaigns";

// Mirrors its migration: change both together.

export type LinkBookingSource = "campaign" | "journey" | "page" | "sequence";
export type LinkBookingState = "booked" | "moved" | "cancelled";

/** Keyed by Arctic's id for it. */
export const linkBookings = pgTable(
  "link_bookings",
  {
    meetingId: text("meeting_id").primaryKey(),
    /** Null for a booking from a page, whose visitor Growth does not know. */
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind").notNull().$type<LinkBookingSource>(),
    sourceId: text("source_id").notNull(),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    state: text("state").notNull().default("booked").$type<LinkBookingState>(),
    bookedAt: timestamp("booked_at", { withTimezone: true }).notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    changedAt: timestamp("changed_at", { withTimezone: true }),
    cancelledBy: text("cancelled_by").$type<"guest" | "host">(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("link_bookings_source_idx").on(t.sourceKind, t.sourceId),
    index("link_bookings_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`),
    index("link_bookings_seen_idx").on(t.seenAt, t.meetingId).where(sql`contact_id IS NOT NULL`),
  ],
);
