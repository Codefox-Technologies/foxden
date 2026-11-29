import type { Role } from "@codefox/shared/access";
import { jsonb, pgTable, text, timestamp, type AnyPgColumn } from "drizzle-orm/pg-core";

/** A person signs in; an agent never does (0033). */
export type UserKind = "person" | "agent";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** NULL for SSO-provisioned users — they have no local password (0006). */
  passwordHash: text("password_hash"),
  // `$type` is what makes `User["role"]` the union rather than `string`, so a
  // read of this column can be handed straight to the shared access predicates
  // without a cast or a re-narrowing at every call site. The database column
  // stays plain text — see 0015's note on why enums are the wrong tool here.
  role: text("role").notNull().default("member").$type<Role>(),
  /** NULL = active. Set = switched off (0010); deleting a user is impossible. */
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  /** 'agent' is always a member with no password: a CHECK holds it (0033). */
  kind: text("kind").notNull().default("person").$type<UserKind>(),
  /** The person answerable for an agent, when Codefox Admin named one Corsac knows. Agents only. */
  ownerUserId: text("owner_user_id").references((): AnyPgColumn => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the cookie token; 30d rolling
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** The suite session (Admin's `sid`) a Codefox sign-in belongs to; a suite sign-out ends these. Null on a password sign-in (0042). */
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
  // The role the invited person gets on first sign-in (migration 0016).
  // Constrained by a CHECK, typed here — see the note on `users.role`.
  role: text("role").notNull().default("member").$type<Role>(),
  tokenHash: text("token_hash").notNull().unique(),
  // Null when Codefox Admin sent the invitation (migration 0025).
  invitedBy: text("invited_by").references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  digestSha256: text("digest_sha256").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => users.id),
  scope: text("scope").notNull().default("full"), // 'read' | 'full' (0008)
  expiresAt: timestamp("expires_at", { withTimezone: true }), // null = never expires
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /** NULL = live. Set = revoked (0022); the row is kept for the record. */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * What an admin, or Codefox Admin (`actorUserId` null), did to a member or a key
 * (0033). Not the evidence chain: `audit_events` is about one document's signing.
 */
export const adminEvents = pgTable("admin_events", {
  id: text("id").primaryKey(),
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  subjectId: text("subject_id").notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
