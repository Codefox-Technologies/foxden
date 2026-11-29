import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** One applied outside write per (organisation, actor, idempotency key), replayed on a retry (0003). */
export const writeReceipts = pgTable(
  "write_receipts",
  {
    organisationId: text("organisation_id").notNull(),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    pageId: text("page_id").notNull(),
    /** sha256 hex of the request it answered: the same key on another request is refused. */
    requestHash: text("request_hash").notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.actorId, t.idempotencyKey] })],
);
