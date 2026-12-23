import { check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * The ledger of free addresses, never the DNS records, so an outage here stops only giving out and releasing
 * names. A name is tied to proven control of an IPv4, not to an account.
 * pending → live → released. Rows are never deleted, which is what makes "a label is never reissued" a unique
 * index.
 */
export const HOSTED_NAME_STATUSES = ["pending", "live", "released"] as const;
export const HOSTED_NAME_RELEASE_REASONS = ["owner", "superseded", "takedown", "expired"] as const;

export const hostedNames = pgTable(
  "hosted_names",
  {
    id: text("id").primaryKey(),
    /** Unique across every row ever, released or not. */
    label: text("label").notNull().unique(),
    /** Public unicast, checked before insert and again before every fetch. */
    ipv4: text("ipv4").notNull(),
    status: text("status", { enum: HOSTED_NAME_STATUSES }).notNull().default("pending"),
    /** In the clear: it is in a plain-HTTP request anyway. Not a credential. */
    challengeToken: text("challenge_token").notNull().unique(),
    /** The body itself is returned once, at claim. */
    challengeBodySha256: text("challenge_body_sha256").notNull(),
    /** Capped at 5: each is an outbound request to a caller-chosen IP. */
    verifyAttempts: integer("verify_attempts").notNull().default(0),
    /** Ten minutes after the claim. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * The name's only owner credential, returned once. Kept after release, so a repeated release still answers
     * success. Plain SHA-256, not `hashToken`: the secret is 32 random bytes, and an unkeyed hash keeps owners
     * able to release across an `APP_SECRET` rotation.
     */
    releaseSecretSha256: text("release_secret_sha256"),
    createdIp: text("created_ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** The weekly cap counts these. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /**
     * When a live name lapses unless its box renews it; the sweep then releases it. Null on every row that never
     * went live.
     */
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    renewedAt: timestamp("renewed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedReason: text("released_reason", { enum: HOSTED_NAME_RELEASE_REASONS }),
  },
  (t) => [
    /**
     * One live name per IPv4: whoever proves control now is the owner, and this makes it a database fact, not the
     * outcome of a race.
     */
    uniqueIndex("hosted_names_live_ipv4_uq").on(t.ipv4).where(sql`${t.status} = 'live'`),
    index("hosted_names_verified_idx").on(t.verifiedAt),
    index("hosted_names_lease_idx").on(t.leaseExpiresAt).where(sql`${t.status} = 'live'`),
    check("hosted_names_status_ck", sql`${t.status} IN ('pending', 'live', 'released')`),
    check(
      "hosted_names_released_reason_ck",
      sql`${t.releasedReason} IS NULL OR ${t.releasedReason} IN ('owner', 'superseded', 'takedown', 'expired')`,
    ),
    check("hosted_names_attempts_ck", sql`${t.verifyAttempts} >= 0 AND ${t.verifyAttempts} <= 5`),
    check(
      "hosted_names_label_ck",
      sql`${t.label} ~ '^[a-z][a-z0-9-]{1,26}[a-z0-9]-[a-z]{4}$' AND position('--' in ${t.label}) = 0`,
    ),
    check(
      "hosted_names_live_ck",
      sql`${t.status} <> 'live' OR (${t.verifiedAt} IS NOT NULL AND ${t.releaseSecretSha256} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL)`,
    ),
    check(
      "hosted_names_released_ck",
      sql`${t.status} <> 'released' OR (${t.releasedAt} IS NOT NULL AND ${t.releasedReason} IS NOT NULL)`,
    ),
    check(
      "hosted_names_unreleased_ck",
      sql`${t.status} = 'released' OR (${t.releasedAt} IS NULL AND ${t.releasedReason} IS NULL)`,
    ),
  ],
);
