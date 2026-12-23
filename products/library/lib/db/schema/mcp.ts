import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Migration 0007 is normative; these mirror its columns (§12, the AI connection).

/** One `create_space` per (organisation, actor, idempotency key): a retry answers with the space the first call made. */
export const spaceReceipts = pgTable(
  "space_receipts",
  {
    organisationId: text("organisation_id").notNull(),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    spaceId: text("space_id").notNull(),
    /** sha256 hex of the request it answered: the same key on another request is refused. */
    requestHash: text("request_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.actorId, t.idempotencyKey] })],
);
