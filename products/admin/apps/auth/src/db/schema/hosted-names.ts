import { check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Free addresses for servers `foxden cloud` rents — `<label>.hosted.codefox.ai`
 * (`modules/hosted-names`).
 *
 * This table is the ledger, never the records: the A records live at the DNS
 * provider, so an outage of this service stops names being given out and
 * released and nothing else (invariant 1). A name is tied to no account — the
 * renter is usually a stranger — but to proven control of an IPv4.
 *
 * Lifecycle: pending (a challenge is out) → live (proven; records written;
 * leased) → released (by its owner's secret, superseded by a later proof for
 * the same IP, taken down by an operator, or expired because its box stopped
 * renewing the lease). Rows are never deleted, which is what
 * makes "a label is never reissued" a unique index rather than a promise.
 */
export const HOSTED_NAME_STATUSES = ["pending", "live", "released"] as const;
export const HOSTED_NAME_RELEASE_REASONS = ["owner", "superseded", "takedown", "expired"] as const;

export const hostedNames = pgTable(
  "hosted_names",
  {
    /** `hn_…`, what the CLI verifies by. */
    id: text("id").primaryKey(),
    /** `<server name>-<4 random letters>`. Unique across every row ever, released or not. */
    label: text("label").notNull().unique(),
    /** Canonical dotted quad, public unicast — checked before insert and again before every fetch. */
    ipv4: text("ipv4").notNull(),
    status: text("status", { enum: HOSTED_NAME_STATUSES }).notNull().default("pending"),
    /**
     * The path segment the responder serves, in the clear: the service builds
     * the URL from it, and it is in a plain-HTTP request anyway. Not a credential.
     */
    challengeToken: text("challenge_token").notNull().unique(),
    /** SHA-256 hex of the body the responder must serve. The body itself is returned once, at claim. */
    challengeBodySha256: text("challenge_body_sha256").notNull(),
    /** Verifications that reached the fetch. Capped at 5 — each one is an outbound request to a caller-chosen IP. */
    verifyAttempts: integer("verify_attempts").notNull().default(0),
    /** The challenge's deadline: ten minutes after the claim. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * SHA-256 hex of the release secret — the name's only owner credential,
     * returned once at verification. Kept after release, so a repeated release
     * with the right secret still answers success.
     *
     * Plain SHA-256 rather than a purpose-keyed `hashToken`: the secret is 32
     * random bytes, so a key adds no resistance to guessing, and an unkeyed
     * hash keeps every owner able to release their name across an
     * `APP_SECRET` restore or rotation.
     */
    releaseSecretSha256: text("release_secret_sha256"),
    /** The caller's IP at claim — the abuse conversation's starting point. */
    createdIp: text("created_ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the name went live. The weekly cap counts these. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /**
     * When a live name lapses unless its box renews it (migration 0034). Set
     * at verification and pushed forward by each renewal; the sweep releases
     * a live name whose lease has run out, so a server deleted outside foxden
     * keeps its name for at most one lease. Null on every row that never went
     * live.
     */
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** The last renewal, for the abuse conversation and for an operator asking "is that box still there?". */
    renewedAt: timestamp("renewed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedReason: text("released_reason", { enum: HOSTED_NAME_RELEASE_REASONS }),
  },
  (t) => [
    /**
     * One live name per IPv4. A verified name replaces the other live name on
     * its address (whoever proves control now is the owner); this makes "at
     * most one" a database fact rather than the outcome of a race.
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
    /** Live means proven, owned and leased: a verification time, a secret and a lease. */
    check(
      "hosted_names_live_ck",
      sql`${t.status} <> 'live' OR (${t.verifiedAt} IS NOT NULL AND ${t.releaseSecretSha256} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL)`,
    ),
    /** Released carries when and why; nothing else does. */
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
