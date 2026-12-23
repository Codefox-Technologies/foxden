import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Mirrors 0004's `api_key`: the suite's shared key store takes a Drizzle table. Records stay on the `sql`
 * template.
 */
export const apiKey = pgTable("api_key", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  principalId: uuid("principal_id").notNull(),
  channel: text("channel").$type<"api_key" | "oauth" | "agent">().notNull(),
  label: text("label").notNull(),
  prefix: text("prefix").notNull(),
  digestSha256: text("digest_sha256").notNull(),
  scope: text("scope").$type<"read" | "readwrite">().notNull(),
  selfApplyAdditive: boolean("self_apply_additive").notNull().default(false),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export type ApiKeyRow = typeof apiKey.$inferSelect;
