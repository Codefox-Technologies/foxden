import { date, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { destinations } from "./destinations";

/**
 * Mirrors outgoing events' migrations: change both together. Their columns on the destinations' tables stay in
 * `./destinations.ts`.
 */

export const destinationEvents = pgTable(
  "destination_events",
  {
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    chosenBy: text("chosen_by").references(() => users.id, { onDelete: "set null" }),
    chosenAt: timestamp("chosen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.destinationId, t.eventType] }), index("destination_events_type_idx").on(t.eventType, t.destinationId)],
);

/** What the limit counts is read from the posts (`eventsToday` in `lib/destinations/posts.ts`). */
export const destinationEventDays = pgTable(
  "destination_event_days",
  {
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    skipped: integer("skipped").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.destinationId, t.day] }), index("destination_event_days_day_idx").on(t.day)],
);

/** Written in the act's transaction while Admin is connected, and kept a day after posting. */
export { suiteEventOutbox } from "@codefox/shared/db/chassis-schema.ts";
