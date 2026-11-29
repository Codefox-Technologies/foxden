import { bigint, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { bytea } from "./types";

export type DocStateName = "idle" | "live" | "clash";

/** Written through lib/doc/log.ts only; its header is the contract. */
export const docState = pgTable("doc_state", {
  pageId: text("page_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  state: text("state").notNull().default("idle").$type<DocStateName>(),
  baseVersion: integer("base_version"),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  snapshot: bytea("snapshot"),
  snapshotSeq: bigint("snapshot_seq", { mode: "number" }).notNull().default(0),
  /** Bumped when a purge rewrites the log (0003): a client holding an older epoch reloads. */
  epoch: integer("epoch").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const docUpdates = pgTable(
  "doc_updates",
  {
    pageId: text("page_id").notNull(),
    organisationId: text("organisation_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    bytes: bytea("bytes").notNull(),
    authorId: text("author_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.seq] })],
);

export const clashes = pgTable("clashes", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  /** NULL when the session had no base: the page had no version when it was opened (0003). */
  baseVersion: integer("base_version"),
  incomingVersion: integer("incoming_version").notNull(),
  ranges: jsonb("ranges").notNull(),
  status: text("status").notNull().default("open").$type<"open" | "resolved">(),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  /** Which side was kept (0003); set exactly when resolved. */
  resolution: text("resolution").$type<"live" | "incoming" | "edited">(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
