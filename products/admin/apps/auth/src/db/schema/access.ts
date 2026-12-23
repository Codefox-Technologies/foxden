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
 * **`role` is the target app's own word and is never mapped across apps**: Fennec's `admin` and Arctic's
 * `admin` are different powers, and a translation table would be a privilege escalation. Revocation is
 * `revoked_at`, never DELETE: the history is the audit trail, and the feed replays from it.
 */
export const appGrants = pgTable(
  "app_grants",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    app: appId("app").notNull(),
    /** Not an enum here: each app owns its list. */
    role: text("role").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    grantedBy: text("granted_by").references(() => identities.id, { onDelete: "set null" }),
    /** NULL for a grant made by hand. Only a rule-sourced grant is ever revoked or re-roled by a directory sync. */
    directoryRuleId: text("directory_rule_id").references(() => directoryRules.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    /**
     * At most one *live* grant per (identity, app). Partial, so a double click cannot make two rows, and a revoked
     * person can be granted again without losing the record.
     */
    uniqueIndex("app_grants_live_uq").on(t.identityId, t.app).where(isNull(t.revokedAt)),
    index("app_grants_identity_idx").on(t.identityId),
  ],
);

/**
 * The access-change feed: append-only, one cursor. **One table, not two**: consumers keep the *highest* cursor
 * per `(identityId, app)`, and two sequences would have no order between a grant and a revocation. The
 * endpoint defaults to `?kinds=revoked` for the first consumers.
 */
export const accessEvents = pgTable(
  "access_events",
  {
    id: text("id").primaryKey(),
    /** Rendered as a zero-padded 20-digit string (`encodeRevocationCursor`), so cursors compare as plain strings. */
    cursor: bigserial("cursor", { mode: "bigint" }).notNull().unique(),
    kind: accessEventKind("kind").notNull(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    app: appId("app").notNull(),
    /**
     * Copied from `app_identities` at write time, not joined at read time: a row must stay replayable after the
     * identity or its mapping is gone.
     */
    externalUserId: text("external_user_id").notNull(),
    /** NULL for a grant. The database enforces the pairing (`access_events_reason_ck`). */
    reason: revocationReason("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("access_events_app_cursor_idx").on(t.app, t.cursor),
    index("access_events_identity_idx").on(t.identityId),
    check(
      "access_events_reason_ck",
      sql`(${t.kind} = 'revoked') = (${t.reason} IS NOT NULL)`,
    ),
  ],
);
