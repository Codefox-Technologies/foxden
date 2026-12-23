import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";

/**
 * `foxden login`: the device grant (RFC 8628) and its token. Only keyed hashes of both are kept, so a database
 * read cannot be replayed as either.
 */

/**
 * created → (approved | denied) → consumed. Every transition is an atomic conditional UPDATE, never
 * read-then-write.
 */
export const deviceCodes = pgTable(
  "device_codes",
  {
    id: text("id").primaryKey(),
    /** `hashToken(deviceCode, 'device')`. The device code itself is never stored. */
    deviceCodeHash: text("device_code_hash").notNull().unique(),
    /**
     * The short code a human types, stored in the clear. Not the secret: it lets a signed-in person *approve* a
     * login, never collect the token, which needs the hashed device code. No vowels, no 0/O/1/I/L.
     */
    userCode: text("user_code").notNull().unique(),
    /** Null until a human approves. */
    identityId: text("identity_id").references(() => identities.id, { onDelete: "cascade" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    deniedAt: timestamp("denied_at", { withTimezone: true }),
    /** Burn marker: single-use. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * RFC 8628 §3.5's `slow_down` is enforced from this column, not in process: the limit protects a row and must
     * hold across a restart.
     */
    lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("device_codes_expires_idx").on(t.expiresAt),
    index("device_codes_identity_idx").on(t.identityId),
    check(
      "device_codes_decision_ck",
      sql`${t.approvedAt} IS NULL OR ${t.deniedAt} IS NULL`,
    ),
    check(
      "device_codes_approver_ck",
      sql`${t.approvedAt} IS NULL OR ${t.identityId} IS NOT NULL`,
    ),
    /** A denial yields no token. */
    check(
      "device_codes_consumed_ck",
      sql`${t.consumedAt} IS NULL OR ${t.approvedAt} IS NOT NULL`,
    ),
    check("device_codes_user_code_ck", sql`${t.userCode} ~ '^[BCDFGHJKMNPQRSTVWXYZ23456789]{8}$'`),
  ],
);

/**
 * The credential `foxden login` stores. Thirty days, so a scripted `foxden update` works. It grants no console
 * access (its own key purpose, table and checks), every use checks that the identity and org are still active,
 * and `revoked_at` kills it.
 */
export const cliTokens = pgTable(
  "cli_tokens",
  {
    id: text("id").primaryKey(),
    /** `hashToken(token, 'cli')`. The token itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** Free text from a client (its hostname): never interpolated, never used as a key. */
    label: text("label"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** Never DELETE, timestamp instead. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("cli_tokens_identity_idx").on(t.identityId),
    index("cli_tokens_expires_idx").on(t.expiresAt),
  ],
);
