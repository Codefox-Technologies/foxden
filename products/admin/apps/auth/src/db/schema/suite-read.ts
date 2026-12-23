import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { appId } from "./enums";
import { identities } from "./identity";

/**
 * When nobody is there (a routine), Admin mints only while the person keeps a standing grant for that
 * requester (`modules/suite-read/presence.ts`): made and taken back by that person alone, never by an Owner.
 * Never deleted or edited back: taking it back sets `revoked_at`, turning it on again is a new row.
 */
export const suiteReadStandingGrants = pgTable(
  "suite_read_standing_grants",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    requester: appId("requester").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    /** At most one live grant per person and requester, never two to revoke. */
    uniqueIndex("suite_read_standing_grants_live_uq").on(t.identityId, t.requester).where(sql`${t.revokedAt} IS NULL`),
    index("suite_read_standing_grants_identity_idx").on(t.identityId),
  ],
);

/**
 * Suite sessions (`sid`) that a suite sign-out ended: never presence again. A `sid` is a digest of a random
 * cookie the sign-out deletes, so it never comes back to life.
 */
export const suiteSessionsEnded = pgTable("suite_sessions_ended", {
  sid: text("sid").primaryKey(),
  endedAt: timestamp("ended_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * When Admin last saw each `sid` with its person signed in here. A suite session is presence only within a
 * short window of this, or of its sign-in (`modules/suite-read/presence.ts`).
 */
export const suiteSessionsSeen = pgTable(
  "suite_sessions_seen",
  {
    sid: text("sid").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("suite_sessions_seen_at_idx").on(t.seenAt)],
);
