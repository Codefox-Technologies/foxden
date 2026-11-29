import type { Role } from "@codefox/shared/access";
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** NULL for SSO-provisioned users — they have no local password. */
  passwordHash: text("password_hash"),
  // `$type` is what makes `User["role"]` the union rather than `string`, so a
  // read of this column can be handed to the shared access predicates without
  // re-narrowing at every call site. The column stays plain text.
  role: text("role").notNull().default("member").$type<Role>(),
  /** 0014: the product's "lead" — a capability on a member, never a third
   * shared role (`lib/auth/roles.ts` maps admin / lead / agent onto this pair). */
  teamLead: boolean("team_lead").notNull().default(false),
  /** 0089: person | agent (a non-human principal; not Cape's call-centre agent role). */
  kind: text("kind").notNull().default("person").$type<"person" | "agent">(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  /** Set when an admin invited the account; `inviteAcceptedAt` once its password was set. */
  invitedAt: timestamp("invited_at", { withTimezone: true }),
  inviteAcceptedAt: timestamp("invite_accepted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256 of the cookie token; 30d rolling
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** The suite session (Admin's `sid`) a Codefox sign-in belongs to; a suite sign-out ends these. Null on a password sign-in (0095). */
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
  tokenHash: text("token_hash").notNull().unique(),
  invitedBy: text("invited_by").notNull().references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  /** 0014: the account the invitation sets up. */
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  digestSha256: text("digest_sha256").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => users.id),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  scope: text("scope").notNull().default("read"), // 'read' | 'readwrite'
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
