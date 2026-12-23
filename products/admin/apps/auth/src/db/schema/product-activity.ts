import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { appId } from "./enums";

/**
 * A copy, never the record: who, what, to what and when, as the product's own ids and action key. No body is
 * stored, because none is sent.
 */
export const productActivity = pgTable(
  "product_activity",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /** With `app`, what makes reading a page twice a no-op. */
    entryId: text("entry_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    action: text("action").notNull(),
    /** `person` | `agent` | `system` | `key` | `outsider`. */
    actorKind: text("actor_kind").notNull(),
    /** The product's own id for the actor; resolved through `app_identities` when it is a person. */
    actorRef: text("actor_ref"),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("product_activity_app_entry_uq").on(t.app, t.entryId),
    index("product_activity_at_idx").on(t.at, t.id),
    index("product_activity_app_at_idx").on(t.app, t.at),
    index("product_activity_actor_idx").on(t.app, t.actorRef, t.at),
  ],
);

export const productActivityCursor = pgTable("product_activity_cursor", {
  app: appId("app").primaryKey(),
  /** The product's own position, opaque here: whatever its last answer returned as `next`. */
  position: text("position"),
  readAt: timestamp("read_at", { withTimezone: true }),
  /** Why the last look failed, in a sentence; null when it worked. */
  lastError: text("last_error"),
});
