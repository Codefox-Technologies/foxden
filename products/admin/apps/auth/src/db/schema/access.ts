import {
  bigserial,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { isNull, sql } from "drizzle-orm";
import { directoryRules } from "./directory";
import { identities } from "./identity";
import { accessEventKind, appId, revocationReason } from "./enums";

/**
 * What an identity may do in a product, and the append-only feed of every
 * change to that.
 */

/**
 * A grant of one app to one identity.
 *
 * **`role` is stored verbatim in the target app's own vocabulary and is never
 * mapped across apps.** Fennec's `admin` and Arctic's `admin` are the same word
 * for different powers over different data; a translation table between them
 * would be a privilege-escalation bug wearing a convenience hat, and matching
 * spellings make one easier to write, not less necessary to refuse. The console
 * shows each app's own words.
 *
 * Revocation is `revoked_at`, never DELETE — the history is the audit trail,
 * and the feed replays from it.
 */
export const appGrants = pgTable(
  "app_grants",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    app: appId("app").notNull(),
    /** The app's own role string. Not an enum here: each app owns its list. */
    role: text("role").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    grantedBy: text("granted_by").references(() => identities.id, { onDelete: "set null" }),
    /**
     * The directory rule that made this grant, or NULL for one made by hand.
     * Only a rule-sourced grant is ever revoked or re-roled by a directory
     * sync (migration 0024).
     */
    directoryRuleId: text("directory_rule_id").references(() => directoryRules.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    /**
     * At most one *live* grant per (identity, app), enforced by the database.
     *
     * Partial, on `revoked_at IS NULL`, which buys both halves at once:
     * granting twice is idempotent (the second insert is rejected, so a
     * double-clicked button cannot produce two rows the revoke path would have
     * to find both of), and revoking preserves history (a revoked row leaves
     * the index, so the same person can be re-granted later without deleting
     * the record that they once lost access).
     *
     * A plain unique would force DELETE-on-revoke and lose the trail.
     */
    uniqueIndex("app_grants_live_uq").on(t.identityId, t.app).where(isNull(t.revokedAt)),
    index("app_grants_identity_idx").on(t.identityId),
  ],
);

/**
 * The access-change feed: append-only, one monotonic cursor, both directions.
 *
 * **Why one table with a `kind` column rather than two tables.** Consumers fold
 * this feed per `(identityId, app)` keeping the *highest* cursor — that is the
 * only rule that makes "granted at 41, revoked at 47" and "revoked at 41,
 * granted at 47" resolve differently, which is the entire point. Two tables
 * would mean two independent `bigserial` sequences with no defined ordering
 * between them, so a consumer could not tell which of a grant and a revocation
 * happened last. A single sequence makes the ordering a database fact.
 *
 * Back-compat with the revocation-only consumers that ship first is structural,
 * not schema-level: the feed endpoint defaults to `?kinds=revoked`, so an app
 * that has never heard of grants sees exactly the feed it was written against.
 *
 * (The plan calls this table `revocations`. It carries grants too, so it is
 * named for what it holds.)
 */
export const accessEvents = pgTable(
  "access_events",
  {
    id: text("id").primaryKey(),
    /**
     * The feed position. `bigserial`, rendered by the shared
     * `encodeRevocationCursor` as a zero-padded 20-digit string so cursors
     * compare correctly as plain strings.
     */
    cursor: bigserial("cursor", { mode: "bigint" }).notNull().unique(),
    kind: accessEventKind("kind").notNull(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    app: appId("app").notNull(),
    /**
     * Copied from `app_identities` at write time, not joined at read time: this
     * row must stay replayable after the identity or its mapping is gone, and
     * the feed must not need a join to serve a page.
     */
    externalUserId: text("external_user_id").notNull(),
    /**
     * Only meaningful for `kind = 'revoked'`; NULL for a grant. The DB enforces
     * that pairing (`access_events_reason_ck` in 0001_init.sql) so a malformed
     * row cannot reach a consumer whose schema requires the field.
     */
    reason: revocationReason("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** How a consumer reads: everything after my cursor, for my app. */
    index("access_events_app_cursor_idx").on(t.app, t.cursor),
    index("access_events_identity_idx").on(t.identityId),
    check(
      "access_events_reason_ck",
      sql`(${t.kind} = 'revoked') = (${t.reason} IS NOT NULL)`,
    ),
  ],
);
