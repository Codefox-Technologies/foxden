import { eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { llmAppLimits } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * Per-app usage control for the gateway — the kill switch and the two
 * ceilings, and the one function that decides whether a call may proceed.
 *
 * Same two-layer shape as `policy.ts`, for the same reason: a pure,
 * hardcoded default that can never be missing or wrong (`DEFAULT_LIMITS`), and
 * a DB-backed read that falls back to it the moment a row is absent or
 * malformed. `llm_app_limits` being empty — its state on every deployment
 * until an owner opens the editor — must leave every product working exactly
 * as it did before the table existed.
 *
 * **The decision itself is a pure function** (`evaluateLimits`), separate from
 * both the DB read and the route. That split is what lets the interesting
 * cases — a disabled app, a spend cap reached to the micro-dollar, an
 * unpriced call that contributes nothing to the spend total — be tested
 * without a database or an HTTP request.
 */

/**
 * The ceiling an app gets when nobody has configured one. Carried over
 * verbatim from the constant that was hardcoded in the gateway route
 * (`MAX_DAILY_CALLS_PER_APP`), so adding this table changed no app's effective
 * behaviour on the day it shipped.
 *
 * Generous on purpose: this is a coarse "that looks like a bug or a stolen
 * credential" backstop, not a rate limiter.
 */
export const DEFAULT_DAILY_CALL_LIMIT = 500;

/**
 * The rolling-30-day spend an app gets when nobody has configured a cap:
 * $100, in integer micro-USD. Added after a stolen-credential
 * incident elsewhere ran up a very large bill. Like the call limit above it is
 * a backstop, not a budget: no app is ever uncapped, and an owner who needs
 * more raises it on `/usage`. A configured row with no spend limit (blank
 * field, NULL column) resolves to this too.
 */
export const DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD = 100_000_000;

export interface AppLimits {
  enabled: boolean;
  /** Calls per rolling 24h. Always a concrete number after resolution. */
  dailyCallLimit: number;
  /** Integer micro-USD per rolling 30 days. Always a concrete number after
   *  resolution: there is no uncapped app. */
  monthlySpendLimitMicroUsd: number;
  /** `false` when no row exists — the console shows "default" rather than
   *  implying an owner chose these numbers. */
  configured: boolean;
  updatedAt: Date | null;
}

export const DEFAULT_LIMITS: AppLimits = {
  enabled: true,
  dailyCallLimit: DEFAULT_DAILY_CALL_LIMIT,
  monthlySpendLimitMicroUsd: DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
  configured: false,
  updatedAt: null,
};

/** Current usage for the app being checked, over the two windows the ceilings
 *  are expressed in. Read in one round-trip by `usageEnforcementSnapshot`. */
export interface UsageSnapshot {
  dailyCalls: number;
  monthlySpendMicroUsd: number;
}

export type LimitRefusalCode =
  | "app_disabled"
  | "daily_call_limit_exceeded"
  | "monthly_spend_limit_exceeded";

export type LimitDecision =
  | { allowed: true }
  | { allowed: false; code: LimitRefusalCode; status: 403 | 429 };

/**
 * May this app make another call right now?
 *
 * Ordered most-decisive first: a disabled app is refused whatever its numbers
 * look like, and the two ceilings are checked cheapest-to-explain first. The
 * codes are distinct on the wire (never one generic `limit_exceeded`) because
 * the three mean genuinely different things to the product on the other end —
 * one is "an owner turned you off", one is "come back tomorrow", one is "the
 * bill is at its cap" — and a client that cannot tell them apart cannot
 * surface anything useful to its own user.
 *
 * `>=`, not `>`: a ceiling of 500 means the 501st call is refused, so the
 * comparison is against the count of calls *already made*.
 */
export function evaluateLimits(limits: AppLimits, usage: UsageSnapshot): LimitDecision {
  if (!limits.enabled) {
    // 403, not 429: retrying changes nothing until a human flips the switch
    // back, and a 429 invites exactly the retry loop that would not help.
    return { allowed: false, code: "app_disabled", status: 403 };
  }
  if (usage.dailyCalls >= limits.dailyCallLimit) {
    return { allowed: false, code: "daily_call_limit_exceeded", status: 429 };
  }
  if (usage.monthlySpendMicroUsd >= limits.monthlySpendLimitMicroUsd) {
    return { allowed: false, code: "monthly_spend_limit_exceeded", status: 429 };
  }
  return { allowed: true };
}

/**
 * Normalize a raw row into resolved limits, replacing anything malformed with
 * the default for that field alone.
 *
 * Field-by-field rather than all-or-nothing, and `enabled` is the deliberate
 * exception: a row whose `daily_call_limit` is somehow zero should not also
 * lose an operator's explicit `enabled = false`. Turning a *disabled* app back
 * on because some other column looked odd is the one failure here that spends
 * money, so the kill switch is honoured as long as it is a real boolean.
 */
export function resolveLimitsFromRow(
  row:
    | {
        enabled: boolean;
        dailyCallLimit: number | null;
        monthlySpendLimitMicroUsd: number | null;
        updatedAt: Date;
      }
    | undefined,
): AppLimits {
  if (!row) return DEFAULT_LIMITS;

  const dailyCallLimit =
    Number.isInteger(row.dailyCallLimit) && (row.dailyCallLimit as number) > 0
      ? (row.dailyCallLimit as number)
      : DEFAULT_DAILY_CALL_LIMIT;

  const monthlySpendLimitMicroUsd =
    Number.isInteger(row.monthlySpendLimitMicroUsd) && (row.monthlySpendLimitMicroUsd as number) > 0
      ? (row.monthlySpendLimitMicroUsd as number)
      : DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD;

  return {
    enabled: row.enabled !== false,
    dailyCallLimit,
    monthlySpendLimitMicroUsd,
    configured: true,
    updatedAt: row.updatedAt,
  };
}

/** The gateway's per-call read: resolved limits for one app. */
export async function resolveAppLimits(db: DbOrTx, app: AppId): Promise<AppLimits> {
  const rows = await db
    .select({
      enabled: llmAppLimits.enabled,
      dailyCallLimit: llmAppLimits.dailyCallLimit,
      monthlySpendLimitMicroUsd: llmAppLimits.monthlySpendLimitMicroUsd,
      updatedAt: llmAppLimits.updatedAt,
    })
    .from(llmAppLimits)
    .where(eq(llmAppLimits.app, app))
    .limit(1);

  return resolveLimitsFromRow(rows[0]);
}

export interface AppLimitsRow extends AppLimits {
  app: AppId;
}

/** Every configured row, for the console's per-app controls table. */
export async function listAppLimits(db: DbOrTx): Promise<AppLimitsRow[]> {
  const rows = await db
    .select({
      app: llmAppLimits.app,
      enabled: llmAppLimits.enabled,
      dailyCallLimit: llmAppLimits.dailyCallLimit,
      monthlySpendLimitMicroUsd: llmAppLimits.monthlySpendLimitMicroUsd,
      updatedAt: llmAppLimits.updatedAt,
    })
    .from(llmAppLimits)
    .orderBy(llmAppLimits.app);

  return rows.map((row) => ({ app: row.app, ...resolveLimitsFromRow(row) }));
}

export class AppLimitsRefused extends Error {
  constructor(
    readonly code: "invalid_daily_call_limit" | "invalid_monthly_spend_limit",
    message: string,
  ) {
    super(message);
    this.name = "AppLimitsRefused";
  }
}

export interface UpsertAppLimitsInput {
  app: AppId;
  enabled: boolean;
  /** `null` clears the override back to `DEFAULT_DAILY_CALL_LIMIT`. */
  dailyCallLimit: number | null;
  /** `null` clears the cap back to `DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD`. */
  monthlySpendLimitMicroUsd: number | null;
  actorIdentityId: string | null;
}

/**
 * Set an app's limits and write the audit row **in the same transaction** —
 * the same rule, and the same rationale, as `upsertRoutingPolicy`: a kill
 * switch that flips with no audit row is a production change nobody can later
 * explain, and an audit row for a flip that rolled back is a history of
 * something that never happened. If anything here deserves that guarantee more
 * than routing does, it is the switch that can stop a product's AI feature.
 *
 * `SELECT` then `UPDATE`/`INSERT` rather than `ON CONFLICT`, so the previous
 * values are available for the audit row's `before`.
 */
export async function upsertAppLimits(db: Db, input: UpsertAppLimitsInput): Promise<void> {
  if (
    input.dailyCallLimit !== null &&
    (!Number.isInteger(input.dailyCallLimit) || input.dailyCallLimit <= 0)
  ) {
    throw new AppLimitsRefused(
      "invalid_daily_call_limit",
      "daily call limit must be a positive integer, or blank for the default.",
    );
  }
  if (
    input.monthlySpendLimitMicroUsd !== null &&
    (!Number.isInteger(input.monthlySpendLimitMicroUsd) || input.monthlySpendLimitMicroUsd <= 0)
  ) {
    throw new AppLimitsRefused(
      "invalid_monthly_spend_limit",
      "monthly spend limit must be a positive amount, or blank for the default.",
    );
  }

  await db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: llmAppLimits.id,
        enabled: llmAppLimits.enabled,
        dailyCallLimit: llmAppLimits.dailyCallLimit,
        monthlySpendLimitMicroUsd: llmAppLimits.monthlySpendLimitMicroUsd,
      })
      .from(llmAppLimits)
      .where(eq(llmAppLimits.app, input.app))
      .limit(1);

    const current = existing[0];
    const before = current
      ? {
          enabled: current.enabled,
          dailyCallLimit: current.dailyCallLimit,
          monthlySpendLimitMicroUsd: current.monthlySpendLimitMicroUsd,
        }
      : null;
    const after = {
      enabled: input.enabled,
      dailyCallLimit: input.dailyCallLimit,
      monthlySpendLimitMicroUsd: input.monthlySpendLimitMicroUsd,
    };

    if (current) {
      await tx
        .update(llmAppLimits)
        .set({ ...after, updatedAt: sql`now()` })
        .where(eq(llmAppLimits.id, current.id));
    } else {
      await tx.insert(llmAppLimits).values({ id: newId("lal"), app: input.app, ...after });
    }

    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_app_limits.updated",
      entityType: "llm_app_limits",
      entityId: input.app,
      before,
      after,
    });
  });
}
