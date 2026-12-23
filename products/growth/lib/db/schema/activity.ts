import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Mirrors its migration: change both together.

/** Ids and an action key, never a body. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    actorType: text("actor_type").notNull().$type<"user" | "system">(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    meta: jsonb("meta").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_events_at_idx").on(t.at), index("audit_events_action_at_idx").on(t.action, t.at)],
);

/**
 * The inbox reaches these tables with its own SQL, so this product's migrated tables must match the shared
 * definition.
 */
export { inboxChoices, inboxNotices } from "@codefox/shared/db/chassis-schema.ts";
