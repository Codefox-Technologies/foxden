import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Single-use email sign-in links.
 *
 * The console's fallback door, for the one failure Google sign-in cannot
 * recover from on its own: an OAuth client that does not yet list this origin's
 * redirect URI locks out everybody, including whoever would go and add it.
 *
 * See `0003_email_signin.sql` for why there is no foreign key to `identities`
 * and why the token is stored as a keyed hash rather than a digest.
 */
export const emailLoginTokens = pgTable(
  "email_login_tokens",
  {
    id: text("id").primaryKey(),
    /** Normalized lowercase, matching `identities.email`. */
    email: text("email").notNull(),
    /** `hashToken(token, 'email_login')` — never the token itself. */
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Set by an atomic conditional UPDATE. See the migration. */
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
