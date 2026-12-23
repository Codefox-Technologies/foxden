import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Single-use email sign-in links. `0003_email_signin.sql` says why there is no foreign key to `identities` and
 * why the token is a keyed hash.
 */
export const emailLoginTokens = pgTable(
  "email_login_tokens",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    /** `hashToken(token, 'email_login')`, never the token itself. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Set by an atomic conditional UPDATE. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    requestedIp: text("requested_ip"),
    requestedUserAgent: text("requested_user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("email_login_tokens_email_idx").on(t.email, t.createdAt),
    index("email_login_tokens_expires_idx").on(t.expiresAt),
  ],
);
