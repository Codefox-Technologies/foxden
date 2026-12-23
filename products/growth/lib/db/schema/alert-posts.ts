import { index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { destinations } from "./destinations";
import { alertFirings, alertRules } from "./listening";

// Mirrors its migration: change both together.

export const alertRuleDestinations = pgTable(
  "alert_rule_destinations",
  {
    ruleId: text("rule_id")
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.destinationId] }), index("alert_rule_destinations_destination_idx").on(t.destinationId)],
);

export const alertPosts = pgTable(
  "alert_posts",
  {
    firingId: text("firing_id")
      .notNull()
      .references(() => alertFirings.id, { onDelete: "cascade" }),
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.firingId, t.destinationId] }), index("alert_posts_destination_idx").on(t.destinationId, t.queuedAt)],
);
