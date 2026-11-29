import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities, orgs } from "./identity";
import { appId, llmAttribution, llmTier, llmUsageStatus } from "./enums";

/**
 * The admin LLM gateway's own tables. Two tables, two very different
 * jobs:
 *
 * - `llm_usage` is an append-only meter. It NEVER holds a content column —
 *   no prompt, no completion, no transcript excerpt — because the whole point
 *   of routing every product's LLM traffic through one service is that this
 *   service's Postgres becomes a single high-value target for exactly the
 *   data it must not also collect. `tests/integration/llm-schema.test.ts`
 *   enumerates `information_schema.columns` and asserts this structurally,
 *   not just by convention.
 * - `llm_routing_policy` is a knob: which model serves which (app, tier).
 *   Deliberately has no `enabled`/quota/throttle column — that is
 *   `llm_app_limits`' job, added in `0006` exactly as this comment originally
 *   said it should be (a migration, not a repurposed column).
 * - `llm_app_limits` is the control plane: per app, may it call at all, and
 *   what are its ceilings. Separate from routing because routing is keyed
 *   `(app, tier)` and a limit is per app — see `0006`'s header.
 */

/**
 * One provider call, two-phase: `beginUsage()` inserts a `started` row before
 * the call so a mid-flight crash still leaves evidence a call was attempted;
 * `finishUsage()` updates it to `succeeded`/`failed` afterward and is
 * best-effort — a failed finish must never fail the completion it is
 * recording. See `modules/llm/usage.ts`.
 *
 * Four token classes, not one, and a rate snapshot per row rather than a join
 * to `pricing.ts` at read time: prices change and cache pricing multiplies
 * differently per class, so a historical row must keep reporting what it
 * actually cost even after `pricing.ts` is edited for new calls.
 */
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /**
     * Nullable: an unresolved attribution (no matching `app_identities` row)
     * still proceeds and still gets billed — see `llmAttribution`. Never
     * cascades on org deletion; usage history must outlive the org.
     */
    orgId: text("org_id").references(() => orgs.id, { onDelete: "set null" }),
    /**
     * The person the call was made for (0049): the product's `externalUserId` through `app_identities`, or the
     * identity itself for Admin's own calls. Null when unresolved and for every row from before 0049.
     */
    identityId: text("identity_id").references(() => identities.id, { onDelete: "set null" }),
    attribution: llmAttribution("attribution").notNull(),
    tier: llmTier("tier").notNull(),
    /** The concrete model the request actually resolved to, via `policy.ts`. */
    model: text("model").notNull(),

    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),

    /**
     * Integer micro-USD (1,000,000 = $1). Nullable — `pricing.ts` returns
     * `null` rather than `0` for an unpriced model, and this column must be
     * able to say "we don't know" without lying that the call was free. The
     * dashboard's "unpriced calls" stat is exactly `cost_micro_usd IS NULL`.
     */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
    /**
     * The per-MTok rate snapshot this row was actually priced at, in integer
     * micro-USD, one per token class. Stored so a later price change (or a
     * cache-multiplier change) cannot rewrite what a historical row is
     * reported to have cost.
     */
    inputRateMicroUsdPerMtok: bigint("input_rate_micro_usd_per_mtok", { mode: "number" }),
    outputRateMicroUsdPerMtok: bigint("output_rate_micro_usd_per_mtok", { mode: "number" }),
    cacheWriteRateMicroUsdPerMtok: bigint("cache_write_rate_micro_usd_per_mtok", {
      mode: "number",
    }),
    cacheReadRateMicroUsdPerMtok: bigint("cache_read_rate_micro_usd_per_mtok", { mode: "number" }),
    /**
     * A transcription's billed audio, in milliseconds (the vendor's per-request
     * floor applied), and the per-hour rate it was priced at — the audio twin
     * of the rate snapshots above (0029). Null on every token-metered row.
     */
    audioMs: integer("audio_ms"),
    audioRateMicroUsdPerHour: bigint("audio_rate_micro_usd_per_hour", { mode: "number" }),
    /**
     * A speech request's billed characters and the per-million-character rate
     * it was priced at (0030). Null on every other row.
     */
    speechChars: integer("speech_chars"),
    speechRateMicroUsdPerMillionChars: bigint("speech_rate_micro_usd_per_million_chars", { mode: "number" }),

    status: llmUsageStatus("status").notNull().default("started"),
    /** `safeErrorCode(...)`-shaped, never free text — never the provider body. */
    errorCode: text("error_code"),
    /**
     * Client-supplied idempotency key. Unique **per app**, not globally —
     * see `0005_llm_usage_request_id_scope.sql`. Arctic and Fennec each
     * generate their own ids with no coordination between them; a global
     * unique index would let one app's credential pre-register ids to deny
     * another app's future calls (a cross-tenant DoS across the exact
     * boundary `FEED_SECRET_*` exists to prevent). The DB is the enforcement
     * point for the per-app retry guarantee, not application code that a new
     * call site could bypass.
     */
    requestId: text("request_id").notNull(),

    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    // Composite, not just requestId — see 0005_llm_usage_request_id_scope.sql
    // and requestId's own doc above.
    uniqueIndex("llm_usage_app_request_id_uq").on(t.app, t.requestId),
    index("llm_usage_app_started_idx").on(t.app, t.startedAt),
    index("llm_usage_org_started_idx").on(t.orgId, t.startedAt),
    index("llm_usage_identity_started_idx").on(t.identityId, t.startedAt).where(sql`${t.identityId} IS NOT NULL`),
  ],
);

/**
 * Which model serves an (app, tier) pair, resolved by `policy.ts` with a
 * hardcoded compile-time fallback for a missing or malformed row — this table
 * being empty, or a row in it being wrong, must never brick a product's AI
 * feature.
 *
 * No `enabled`/quota/throttle column — that is `llmAppLimits` below.
 */
export const llmRoutingPolicy = pgTable(
  "llm_routing_policy",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    tier: llmTier("tier").notNull(),
    model: text("model").notNull(),
    maxOutputTokens: integer("max_output_tokens").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("llm_routing_policy_app_tier_uq").on(t.app, t.tier)],
);

/**
 * Per-app usage control: the gateway's kill switch and its two ceilings.
 *
 * Every column is nullable-or-defaulted so that **an app with no row here
 * behaves exactly as it did before this table existed** — enabled, with the
 * compile-time daily call ceiling and no spend cap. That is the same property
 * `llm_routing_policy` has and for the same reason: a fresh deployment, or an
 * app an operator has simply never configured, must not have its AI feature
 * bricked by a table nobody has filled in.
 *
 * `null` in either ceiling falls back to `limits.ts`'s default. Earlier
 *  a null `monthlySpendLimitMicroUsd` meant uncapped (see `0006`); it now
 * means `DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD`, so no app is uncapped.
 */
export const llmAppLimits = pgTable(
  "llm_app_limits",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /** False refuses every call for this app at the gateway with `app_disabled`. */
    enabled: boolean("enabled").notNull().default(true),
    /** Calls per rolling 24h. `null` → `DEFAULT_DAILY_CALL_LIMIT`. */
    dailyCallLimit: integer("daily_call_limit"),
    /** Integer micro-USD over a rolling 30 days. `null` → `DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD`. */
    monthlySpendLimitMicroUsd: bigint("monthly_spend_limit_micro_usd", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("llm_app_limits_app_uq").on(t.app)],
);
