import type { Role } from "@codefox/shared/access";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** NULL for SSO-provisioned users — they have no local password (0010). */
  passwordHash: text("password_hash"),
  // `$type` is what makes `User["role"]` the union rather than `string`, so a
  // read of this column can be handed to the shared access predicates without
  // re-narrowing at every call site. The column stays plain text.
  role: text("role").notNull().default("member").$type<Role>(),
  /**
   * `person`, or `agent` (migration 0016): a
   * non-human principal made by Codefox Admin's member invitation. An agent has
   * no password, never signs in, is always a member, and is reached only
   * through the suite MCP gateway.
   */
  kind: text("kind").notNull().default("person").$type<"person" | "agent">(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the cookie token; 30d rolling
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reauthAt: timestamp("reauth_at", { withTimezone: true }), // appended by 0006
  /** The suite session (Admin's `sid`) a Codefox sign-in belongs to; a suite sign-out ends these. Null on a password sign-in (0019). */
  codefoxSid: text("codefox_sid"),
});

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), // sha256 hex
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  digestSha256: text("digest_sha256").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => users.id),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  scope: text("scope").notNull().default("read"), // 'read' | 'readwrite' — CHECK api_keys_scope_check (0009)
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
