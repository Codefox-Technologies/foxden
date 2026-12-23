import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities, orgs } from "./identity";
import { appId, llmAttribution, llmTier, llmUsageStatus } from "./enums";

/**
 * `llm_usage` is an append-only meter and NEVER holds content: no prompt, completion or transcript excerpt.
 * This database would otherwise be one target holding every product's AI traffic.
 * `llm_routing_policy` is keyed `(app, tier)`; `llm_app_limits` is per app, so limits never go in the routing
 * table.
 * `llm_kept_answers` is the one exception that holds an answer: only when the caller asked (`keepForRepeat`),
 * only to answer a repeat of the same app, request id and person, and never past 30 minutes.
 */

/**
 * Two-phase: `beginUsage()` inserts `started` before the call, so a crash leaves evidence; `finishUsage()` is
 * best-effort and must never fail the completion it records. The rates are stored per row, because prices
 * change and an old row must keep saying what it cost.
 */
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /**
     * Null when unresolved, and still billed (see `llmAttribution`). Never cascades: usage history outlives the
     * org.
     */
    orgId: text("org_id").references(() => orgs.id, { onDelete: "set null" }),
    /**
     * The person the call was made for: the product's `externalUserId` through `app_identities`, or the identity
     * itself for Admin's own calls. Null when unresolved.
     */
    identityId: text("identity_id").references(() => identities.id, { onDelete: "set null" }),
    attribution: llmAttribution("attribution").notNull(),
    tier: llmTier("tier").notNull(),
    model: text("model").notNull(),

    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),

    /** Integer micro-USD (1,000,000 = $1). NULL means unpriced, never free. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
    /** The per-MTok rates this row was priced at, in integer micro-USD. */
    inputRateMicroUsdPerMtok: bigint("input_rate_micro_usd_per_mtok", { mode: "number" }),
    outputRateMicroUsdPerMtok: bigint("output_rate_micro_usd_per_mtok", { mode: "number" }),
    cacheWriteRateMicroUsdPerMtok: bigint("cache_write_rate_micro_usd_per_mtok", {
      mode: "number",
    }),
    cacheReadRateMicroUsdPerMtok: bigint("cache_read_rate_micro_usd_per_mtok", { mode: "number" }),
    /** Billed milliseconds (the vendor's per-request floor applied) and the per-hour rate. Null on other rows. */
    audioMs: integer("audio_ms"),
    audioRateMicroUsdPerHour: bigint("audio_rate_micro_usd_per_hour", { mode: "number" }),
    /** Billed characters and the per-million-character rate. Null on other rows. */
    speechChars: integer("speech_chars"),
    speechRateMicroUsdPerMillionChars: bigint("speech_rate_micro_usd_per_million_chars", { mode: "number" }),
    /** The count of pictures billed. Null on other rows. Never the prompt, never the picture. */
    images: integer("images"),

    status: llmUsageStatus("status").notNull().default("started"),
    /** `safeErrorCode(...)`-shaped, never free text and never the provider body. */
    errorCode: text("error_code"),
    /**
     * The client's idempotency key. Unique **per app**, not globally: otherwise one app could register ids ahead
     * and deny another app's calls. The database enforces it, so a new call site cannot bypass it.
     */
    requestId: text("request_id").notNull(),

    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("llm_usage_app_request_id_uq").on(t.app, t.requestId),
    index("llm_usage_app_started_idx").on(t.app, t.startedAt),
    index("llm_usage_org_started_idx").on(t.orgId, t.startedAt),
    index("llm_usage_identity_started_idx").on(t.identityId, t.startedAt).where(sql`${t.identityId} IS NOT NULL`),
    // The migration builds it `INCLUDE (app, identity_id, cost_micro_usd)`: the deployment and person ceilings'
    // read.
    index("llm_usage_started_idx").on(t.startedAt),
  ],
);

/**
 * `policy.ts` falls back to a built-in route for a missing or malformed row: this table must never brick a
 * product's AI.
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
 * An app with no row is enabled with the defaults, so a table nobody filled in bricks nothing. A `null`
 * ceiling is `limits.ts`'s default: no app is uncapped.
 */
export const llmAppLimits = pgTable(
  "llm_app_limits",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /** False refuses every call for this app with `app_disabled`. */
    enabled: boolean("enabled").notNull().default(true),
    /** False refuses `/api/llm/image` with `images_disabled` and leaves the app's chat alone. */
    imagesEnabled: boolean("images_enabled").notNull().default(true),
    /** Per rolling 24h. `null` is `DEFAULT_DAILY_CALL_LIMIT`. */
    dailyCallLimit: integer("daily_call_limit"),
    /** Integer micro-USD over a rolling 30 days. `null` is `DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD`. */
    monthlySpendLimitMicroUsd: bigint("monthly_spend_limit_micro_usd", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("llm_app_limits_app_uq").on(t.app)],
);

/**
 * At most one row (`id = 'deployment'`). `null` is the env's plan value, else `limits.ts`'s backstop. A row
 * can lower a plan value, never raise it (`resolveDeploymentLimits` clamps on every read).
 */
export const llmDeploymentLimits = pgTable("llm_deployment_limits", {
  id: text("id").primaryKey().default("deployment"),
  personDailyCallLimit: integer("person_daily_call_limit"),
  personMonthlySpendLimitMicroUsd: bigint("person_monthly_spend_limit_micro_usd", { mode: "number" }),
  totalMonthlySpendLimitMicroUsd: bigint("total_monthly_spend_limit_micro_usd", { mode: "number" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Kept only when the request asked (`keepForRepeat`) and the answer is final (never a timeout or an outage),
 * to answer a repeat of the same `(app, request_id, external_user_id)` without billing again
 * (`modules/llm/kept-answers.ts`). This holds content, so it answers for 25 minutes, is swept within five
 * more, and is read for nothing else.
 */
export const llmKeptAnswers = pgTable(
  "llm_kept_answers",
  {
    app: appId("app").notNull(),
    requestId: text("request_id").notNull(),
    /** A kept answer answers only that person. */
    externalUserId: text("external_user_id"),
    status: integer("status").notNull(),
    answer: text("answer").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.requestId] }), index("llm_kept_answers_created_idx").on(t.createdAt)],
);
