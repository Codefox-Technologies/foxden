import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { partners } from "./partners";

/**
 * Partner Portal identity (Phase 2, PRD P-1 / P-8) — a person who signs in on
 * behalf of a partner.
 *
 * A separate table rather than a "partner" role on `users`, on purpose. Every
 * CRM page is guarded by `requireUser()`, whose contract is "a row in users gets
 * in"; putting partners in that table would make every page written from then on
 * default to partner-visible unless someone remembered a check. Here the breach
 * is unrepresentable rather than merely guarded: `requireUser` reads
 * `crm_session` and joins `users`, `requirePartner` reads `partner_session` and
 * joins `partner_users`, and neither can resolve the other's token — so a
 * forgotten check fails closed.
 *
 * Many-to-one on `partners`: a partner firm can have two people signed in. The
 * reverse (one person under two partner brands) is not supported in this phase —
 * an account maps to exactly one partner record.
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
    // NULL until the invite is consumed. Same meaning as users.passwordHash:
    // a NULL hash can never verify.
    passwordHash: text("password_hash"),
    // Single-use invite: only the HMAC hash is stored and consuming it NULLs the
    // pair. The same mechanism serves "forgot password".
    inviteTokenHash: text("invite_token_hash"),
    inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    // Revokes one person's access without touching the partnership.
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Case-insensitive: one portal account per email address, enforced on
    // lower() at the DB so it holds even if a caller forgets to normalise.
    uniqueIndex("partner_users_email_uq").on(sql`lower(${t.email})`),
    index("partner_users_partner_idx").on(t.partnerId),
    // Partial + unique: carries only live invites, and a hash resolves to at
    // most one account.
    uniqueIndex("partner_users_invite_uq")
      .on(t.inviteTokenHash)
      .where(sql`${t.inviteTokenHash} IS NOT NULL`),
  ],
);

/**
 * Mirrors `auth_sessions`, deliberately as a different table — that separation
 * is the whole safety argument above. The raw token lives only in the
 * `partner_session` cookie; only its HMAC hash (keyed by APP_SECRET via
 * `hashToken(_, "partner-session")`) is stored, under a different key domain
 * than staff sessions.
 *
 * CASCADE here — unlike `partnerUsers.partnerId` — because a session is
 * disposable state, not a record.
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
  // Indexed for the P-9 rule: a password change deletes every OTHER session row
  // for that user.
  (t) => [index("partner_sessions_user_idx").on(t.partnerUserId)],
);
