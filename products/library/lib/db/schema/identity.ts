import type { Role } from "@codefox/shared/access";
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Migration 0001 is normative; these mirror its columns. Constraints, composite foreign keys,
// partial indexes and triggers live in the SQL only.

export const organisations = pgTable("organisations", {
  id: text("id").primaryKey(),
  domain: text("domain").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** 0064: whether a part of the brain with no switch of its own is on. NULL (an organisation from before it) is off. */
  brainOnByDefault: boolean("brain_on_by_default"),
});

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  kind: text("kind").notNull().default("person").$type<"person" | "agent">(),
  /** An agent's accountable person; always NULL for a person (0002). */
  ownerUserId: text("owner_user_id"),
  email: text("email").notNull(),
  name: text("name").notNull(),
  image: text("image"),
  // `$type` makes a read the shared union, so it goes straight to the access predicates.
  role: text("role").notNull().default("member").$type<Role>(),
  /** NULL for anyone who signs in through Codefox, Google or Microsoft. */
  passwordHash: text("password_hash"),
  /** NULL = active. A user is switched off, never deleted. */
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sessionDigest(token), never the token
  userId: text("user_id").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** The suite session (Admin's `sid`) a Codefox sign-in belongs to; a suite sign-out ends these. Null on a password sign-in (0089). */
  codefoxSid: text("codefox_sid"),
});
