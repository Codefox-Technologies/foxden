import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { partners } from "./partners";

/**
 * A separate table rather than a role on `users`, on purpose: `requireUser` lets in any row of `users`,
 * while `requirePartner` reads `partner_session` and joins this one. Neither can resolve the other's
 * token, so a forgotten check fails closed. A firm can have several people; an account maps to exactly one
 * partner.
 */
export const partnerUsers = pgTable(
  "partner_users",
  {
    id: text("id").primaryKey(),
    // RESTRICT: a partner with portal accounts is a live external relationship.
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    // NULL until the invite is consumed: a NULL hash can never verify.
    passwordHash: text("password_hash"),
    // Only the HMAC hash is stored, and consuming it NULLs the pair. The same mechanism serves "forgot
    // password".
    inviteTokenHash: text("invite_token_hash"),
    inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    // Revokes one person's access without touching the partnership.
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One portal account per email address, on lower() at the DB so it holds even if a caller forgets to
    // normalise.
    uniqueIndex("partner_users_email_uq").on(sql`lower(${t.email})`),
    index("partner_users_partner_idx").on(t.partnerId),
    // Partial and unique: carries only live invites, and a hash resolves to at most one account.
    uniqueIndex("partner_users_invite_uq")
      .on(t.inviteTokenHash)
      .where(sql`${t.inviteTokenHash} IS NOT NULL`),
  ],
);

/**
 * Deliberately not `auth_sessions`. Only the token's HMAC hash is stored, under a different key domain
 * than staff sessions (`hashToken(_, "partner-session")`). CASCADE: a session is disposable state, not a
 * record.
 */
export const partnerSessions = pgTable(
  "partner_sessions",
  {
    id: text("id").primaryKey(),
    partnerUserId: text("partner_user_id")
      .notNull()
      .references(() => partnerUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // For the rule that a password change deletes every OTHER session of that user.
  (t) => [index("partner_sessions_user_idx").on(t.partnerUserId)],
);
