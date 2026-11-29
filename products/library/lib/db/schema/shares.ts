import { boolean, date, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Shares (design §8.4, 0021_shares): a page shared with a colleague, with someone outside
 * by email, or by a link, every view of one, and an outsider's verification and visit. Mirrors 0021's
 * columns (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

export type ShareKind = "member" | "email" | "link";
export type ShareRevokedWhy = "revoked" | "moved" | "replaced";

export const shares = pgTable("shares", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  kind: text("kind").notNull().$type<ShareKind>(),
  /** The pinned version; null for a link that follows the latest, or a pin whose version has gone. */
  versionId: text("version_id"),
  followsLatest: boolean("follows_latest").notNull().default(false),
  userId: text("user_id"),
  email: text("email"),
  tokenHash: text("token_hash"),
  passwordHash: text("password_hash"),
  verify: boolean("verify").notNull().default(false),
  label: text("label"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedBy: text("revoked_by"),
  revokedWhy: text("revoked_why").$type<ShareRevokedWhy>(),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
});

export const shareViews = pgTable("share_views", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  shareId: text("share_id").notNull(),
  version: integer("version"),
  viewerId: text("viewer_id"),
  email: text("email"),
  browser: text("browser").notNull(),
  viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const shareSessions = pgTable("share_sessions", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  /** The share this visit is in, or null for a room's (0023: exactly one of the two). */
  shareId: text("share_id"),
  roomId: text("room_id"),
  inviteeId: text("invitee_id"),
  email: text("email"),
  passwordOk: boolean("password_ok").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const shareCodes = pgTable("share_codes", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  /** The share the code opens, or null for a room's (0023: exactly one of the two). */
  shareId: text("share_id"),
  roomId: text("room_id"),
  inviteeId: text("invitee_id"),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  tries: integer("tries").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AttemptKind = "code-address" | "code-link" | "password";

export const outsiderAttempts = pgTable("outsider_attempts", {
  kind: text("kind").notNull().$type<AttemptKind>(),
  subject: text("subject").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A version a person says went outside Library another way (0073; lib/history/sent-outside.ts): by their own mail, in
 * a meeting, before Library existed. Counted with rooms and pinned shares as sent, so signed off. Withdrawn, never deleted.
 */
export const outsideSends = pgTable("outside_sends", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").notNull(),
  versionId: text("version_id").notNull(),
  /** The day it went, YYYY-MM-DD. */
  sentOn: date("sent_on", { mode: "string" }).notNull(),
  note: text("note"),
  how: text("how").notNull().$type<"screen" | "mcp">(),
  recordedBy: text("recorded_by").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  withdrawnBy: text("withdrawn_by"),
});
