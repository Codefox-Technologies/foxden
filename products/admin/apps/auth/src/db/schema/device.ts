import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";

/**
 * `foxden login` — the OAuth 2.0 device authorization grant (RFC 8628) and the
 * credential it produces.
 *
 * Why a device grant and not the PKCE flow in `oauth.ts`: the CLI has no
 * browser to be redirected back into and no place to keep a client secret. The
 * device grant is the shape designed for exactly that — the CLI shows a short
 * code, the human approves it in whatever browser they already have signed in
 * (Google, through this console's own front door), and the CLI polls.
 *
 * Neither table stores a presentable secret: only keyed hashes of the device
 * code and of the issued token are kept, so a database read cannot be replayed
 * as either.
 */

/**
 * One in-flight `foxden login`.
 *
 * Lifecycle, and every transition is an atomic conditional UPDATE rather than
 * a read-then-write: created → (approved | denied) → consumed. A row that
 * expires in any state stays for the audit trail; `pruneExpiredDeviceCodes`
 * is what eventually removes it.
 */
export const deviceCodes = pgTable(
  "device_codes",
  {
    id: text("id").primaryKey(),
    /** `hashToken(deviceCode, 'device')`. The device code itself is never stored. */
    deviceCodeHash: text("device_code_hash").notNull().unique(),
    /**
     * The short code a human types into `/device`, stored in the clear.
     *
     * Deliberate, and it is not the secret: possessing a user code lets you
     * *approve* a login, which already requires being signed in here, and it
     * does NOT let you collect the resulting token — that needs the device
     * code, which is hashed. The clear column is what makes the lookup a
     * primary-key-shaped read rather than a table scan of hashes.
     *
     * Uppercase, no vowels (no accidental words), no 0/O/1/I/L — the pairs
     * people mistype when reading a code off one screen and into another.
     */
    userCode: text("user_code").notNull().unique(),
    /** Null until a human approves; the identity that did the approving. */
    identityId: text("identity_id").references(() => identities.id, { onDelete: "cascade" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    deniedAt: timestamp("denied_at", { withTimezone: true }),
    /** Burn marker — the poll that collected the token. Single-use. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * When the CLI last polled. RFC 8628 §3.5's `slow_down` is enforced from
     * this column rather than from an in-process bucket: the limit protects a
     * row, not a caller, and it has to hold across a restart.
     */
    lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("device_codes_expires_idx").on(t.expiresAt),
    index("device_codes_identity_idx").on(t.identityId),
    /** Approved and denied are exclusive: a row is never both. */
    check(
      "device_codes_decision_ck",
      sql`${t.approvedAt} IS NULL OR ${t.deniedAt} IS NULL`,
    ),
    /** An approval has an approver. Nothing is approved by nobody. */
    check(
      "device_codes_approver_ck",
      sql`${t.approvedAt} IS NULL OR ${t.identityId} IS NOT NULL`,
    ),
    /** Only an approved request can be consumed — a denial yields no token. */
    check(
      "device_codes_consumed_ck",
      sql`${t.consumedAt} IS NULL OR ${t.approvedAt} IS NOT NULL`,
    ),
    check("device_codes_user_code_ck", sql`${t.userCode} ~ '^[BCDFGHJKMNPQRSTVWXYZ23456789]{8}$'`),
  ],
);

/**
 * The credential `foxden login` writes to `~/.config/foxden/credentials.json`.
 *
 * Thirty days, not the console's twelve hours: this is not a browser session a
 * person renews with one redirect, it is what makes an operator's scripted
 * `foxden update` work at 3 a.m. The compensating controls are that it grants
 * no console access at all (different key purpose, different table, checked by
 * different code), that every use re-checks the identity and org are still
 * active, and that `revoked_at` kills it centrally.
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
    /**
     * What the operator will recognise in a list — the CLI sends its hostname.
     * Free text from a client, so it is never interpolated anywhere and never
     * used as a key; it exists so "revoke the one on the old laptop" is a
     * possible sentence.
     */
    label: text("label"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Best-effort, one write per use — enough to spot a token nobody uses. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** Kill switch, house pattern: never DELETE, timestamp instead. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("cli_tokens_identity_idx").on(t.identityId),
    index("cli_tokens_expires_idx").on(t.expiresAt),
  ],
);
