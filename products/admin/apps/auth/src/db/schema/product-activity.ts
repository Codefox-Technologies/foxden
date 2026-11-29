import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { appId } from "./enums";

/**
 * What happened in each product, as Admin read it from the product's own log (`@codefox/shared/contracts/activity`),
 * so the Activity log shows every product in one place and an anomaly detector has one table to read.
 *
 * A copy, never the record: the product's log is the record, and a row here says only who, what, to what and when,
 * as the product's own ids and action key. No body is stored, because none is sent.
 */
export const productActivity = pgTable(
  "product_activity",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /** The row's id in the product. With `app`, what makes reading a page twice a no-op. */
    entryId: text("entry_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    action: text("action").notNull(),
    /** `person` | `agent` | `system` | `key` | `outsider`. */
    actorKind: text("actor_kind").notNull(),
    /** The product's own id for the actor; resolved to a person through `app_identities` when it is one. */
    actorRef: text("actor_ref"),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("product_activity_app_entry_uq").on(t.app, t.entryId),
    // The Activity log's own order, every product together, a page at a time.
    index("product_activity_at_idx").on(t.at, t.id),
    index("product_activity_app_at_idx").on(t.app, t.at),
    // The Activity log narrowed to one person (migration 0046).
    index("product_activity_actor_idx").on(t.app, t.actorRef, t.at),
  ],
);

/** How far Admin has read each product's log, and what the last look said. */
export const productActivityCursor = pgTable("product_activity_cursor", {
  app: appId("app").primaryKey(),
  /** The product's own position, opaque here: whatever its last answer returned as `next`. */
  position: text("position"),
  readAt: timestamp("read_at", { withTimezone: true }),
  /** Why the last look failed, in a sentence; null when it worked. */
  lastError: text("last_error"),
});
