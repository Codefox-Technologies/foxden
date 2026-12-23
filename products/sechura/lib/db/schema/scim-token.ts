import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Mirrors 0054's `scim_token`: the suite's shared key store takes a Drizzle table. */
export const scimToken = pgTable("scim_token", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull(),
  label: text("label").notNull(),
  prefix: text("prefix").notNull(),
  digestSha256: text("digest_sha256").notNull(),
  createdBy: uuid("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: uuid("revoked_by"),
});
