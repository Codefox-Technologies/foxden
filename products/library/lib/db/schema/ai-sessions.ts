import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Mirrors migration 0034, which is normative. */

/** `named`: an `mcs_` session a relayed conversation or `start_ai_session` named. `idle`: an `ais_` run of one credential's writes with no session. */
export type AiSessionKind = "named" | "idle";

export const aiSessions = pgTable("ai_sessions", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  /** The person (or agent identity) the credential is. */
  userId: text("user_id").notNull(),
  /** The credential it was handed to: the key's row id, or `foxden_gateway`. */
  keyRef: text("key_ref").notNull(),
  /** The OAuth client's name, the key's label, or the gateway. */
  client: text("client").notNull(),
  kind: text("kind").notNull().$type<AiSessionKind>(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One person's revert of one session, keyed by their idempotency key; `afterPageId` is how far it has got. */
export const sessionReverts = pgTable("session_reverts", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  sessionId: text("session_id").notNull(),
  byId: text("by_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  afterPageId: text("after_page_id"),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type RevertOutcome = "reverted" | "merged" | "trashed" | "unchanged" | "conflict" | "clash" | "read-only" | "purged" | "in-trash" | "no-earlier";

export const sessionRevertPages = pgTable("session_revert_pages", {
  revertId: text("revert_id").notNull(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  outcome: text("outcome").notNull().$type<RevertOutcome>(),
  version: integer("version"),
  detail: jsonb("detail").notNull().$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
