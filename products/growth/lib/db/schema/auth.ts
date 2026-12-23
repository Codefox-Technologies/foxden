import type { Role } from "@codefox/shared/access";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Mirrors its migrations: change both together.

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Null for a person who signs in through Admin, Google or Microsoft. */
  passwordHash: text("password_hash"),
  // `$type` makes `User["role"]` the union, so it can be handed to the shared access predicates as it is. The column
  // stays plain text.
  role: text("role").notNull().default("member").$type<Role>(),
  /** `agent`: a non-human principal with no password, never signing in. */
  kind: text("kind").notNull().default("person").$type<"person" | "agent">(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the cookie token (packages/shared/src/auth/db-session.ts)
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** For a sensitive change (packages/shared/src/auth/step-up.ts). */
  reauthAt: timestamp("reauth_at", { withTimezone: true }),
  /** A suite sign-out ends the sessions that carry it. Null on a password sign-in. */
  codefoxSid: text("codefox_sid"),
});

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), // sha256 hex
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

export const userInvites = pgTable("user_invites", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  /** The level the person gets when they accept: CHECK user_invites_role_check. */
  role: text("role").notNull().default("member").$type<Role>(),
  tokenHash: text("token_hash").notNull().unique(), // sha256 hex of the link's token
  invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  digestSha256: text("digest_sha256").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => users.id),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  scope: text("scope").notNull().default("read"), // 'read' | 'readwrite': CHECK api_keys_scope_check
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
