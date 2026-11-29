import { bigint, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** What happened to a page (0056): a version made (its first is `created`), or the page renamed, moved, trashed or restored. */
export type PageChangeKind = "created" | "edited" | "renamed" | "moved" | "trashed" | "restored";

/**
 * The changes feed's rows (0056, lib/changes/feed.ts), written only by triggers on `versions` and `pages` and numbered
 * (`pos`) at commit; never written here. Migration 0056 is normative; these mirror its columns.
 */
export const pageChanges = pgTable("page_changes", {
  seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  organisationId: text("organisation_id").notNull(),
  pos: bigint("pos", { mode: "number" }),
  pageId: text("page_id").notNull(),
  spaceId: text("space_id").notNull(),
  change: text("change").notNull().$type<PageChangeKind>(),
  versionId: text("version_id"),
  version: integer("version"),
  actorIds: text("actor_ids").array().notNull().default([]),
  channel: text("channel"),
  mcpSessionId: text("mcp_session_id"),
  size: bigint("size", { mode: "number" }),
  sizeBefore: bigint("size_before", { mode: "number" }),
  linesAdded: integer("lines_added"),
  linesRemoved: integer("lines_removed"),
  fromSpaceId: text("from_space_id"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
