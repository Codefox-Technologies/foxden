import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { identities } from "./identity";

/**
 * Actions are `lowercase_noun.past_tense_verb`, noun first so filtering by subject is a prefix match.
 * `actor_identity_id` is `ON DELETE SET NULL`, not cascade: removing a person must never erase what they did.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    actorIdentityId: text("actor_identity_id").references(() => identities.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entityType, t.entityId),
    index("audit_log_created_idx").on(t.createdAt),
    index("audit_log_created_id_idx").on(t.createdAt, t.id),
    index("audit_log_actor_idx").on(t.actorIdentityId),
  ],
);
