import { eq, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import { llmPlanCeilings } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { llmAppLimits, llmDeploymentLimits } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";

/**
 * An empty `llm_app_limits` must leave every product working, so a missing or malformed row falls back to
 * `DEFAULT_LIMITS`. The decision is pure (`evaluateLimits`), so it is tested without a database.
 */

/** A coarse backstop for a bug or a stolen credential, not a rate limiter. */
export const DEFAULT_DAILY_CALL_LIMIT = 500;

/**
 * $100 in integer micro-USD over a rolling 30 days, a backstop against a stolen credential: no app is ever
 * uncapped. A row with no spend limit resolves to this too.
 */
export const DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD = 100_000_000;

export interface AppLimits {
  enabled: boolean;
  /**
   * False refuses `/api/llm/image` with `images_disabled` and leaves the app's chat alone. True when no row says
   * otherwise.
   */
  imagesEnabled: boolean;
  dailyCallLimit: number;
  /** Integer micro-USD per rolling 30 days. There is no uncapped app. */
  monthlySpendLimitMicroUsd: number;
  /** `false` when no row exists: the console shows "default". */
  configured: boolean;
  updatedAt: Date | null;
}

export const DEFAULT_LIMITS: AppLimits = {
  enabled: true,
  imagesEnabled: true,
  dailyCallLimit: DEFAULT_DAILY_CALL_LIMIT,
  monthlySpendLimitMicroUsd: DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
  configured: false,
  updatedAt: null,
};

/** One person across every app. They stop a stolen session or a runaway loop, not a busy day. */
export const DEFAULT_PERSON_DAILY_CALL_LIMIT = 1_000;
export const DEFAULT_PERSON_MONTHLY_SPEND_LIMIT_MICRO_USD = 100_000_000;

export interface PlanCeilings {
  personDailyCallLimit: number | null;
  personMonthlySpendLimitMicroUsd: number | null;
  totalMonthlySpendLimitMicroUsd: number | null;
}

export const NO_PLAN: PlanCeilings = {
  personDailyCallLimit: null,
  personMonthlySpendLimitMicroUsd: null,
  totalMonthlySpendLimitMicroUsd: null,
};

/** One Foxden is one customer, so the deployment total is the organisation's cap, client orgs included. */
export interface DeploymentLimits {
  personDailyCallLimit: number;
  personMonthlySpendLimitMicroUsd: number;
  /** `null`: no total. */
  totalMonthlySpendLimitMicroUsd: number | null;
  /** The console may not go above these. */
  plan: PlanCeilings;
  configured: boolean;
}

export type CallLimits = AppLimits & { deployment?: DeploymentLimits };

export interface UsageSnapshot {
  dailyCalls: number;
  monthlySpendMicroUsd: number;
  /** Absent: not read, so no total is checked. */
  totalMonthlySpendMicroUsd?: number;
  /** Absent or null: no identity, so no person ceiling applies. */
  person?: { dailyCalls: number; monthlySpendMicroUsd: number } | null;
}

type LimitRefusalCode =
  | "app_disabled"
  | "daily_call_limit_exceeded"
  | "monthly_spend_limit_exceeded"
  | "total_monthly_spend_limit_exceeded"
  | "person_daily_call_limit_exceeded"
  | "person_monthly_spend_limit_exceeded";

type LimitDecision =
  | { allowed: true }
  | { allowed: false; code: LimitRefusalCode; status: 403 | 429 };

/**
 * Most decisive first. The codes stay distinct on the wire, because a product must tell its user different
 * things for each. `>=`, not `>`: the count is of calls *already made*, so a ceiling of 500 refuses the 501st.
 */
export function evaluateLimits(limits: CallLimits, usage: UsageSnapshot): LimitDecision {
  if (!limits.enabled) {
    // 403, not 429: retrying changes nothing until a person flips the switch, and a 429 invites a retry loop.
    return { allowed: false, code: "app_disabled", status: 403 };
  }
  if (usage.dailyCalls >= limits.dailyCallLimit) {
    return { allowed: false, code: "daily_call_limit_exceeded", status: 429 };
  }
  if (usage.monthlySpendMicroUsd >= limits.monthlySpendLimitMicroUsd) {
    return { allowed: false, code: "monthly_spend_limit_exceeded", status: 429 };
  }
  // The total first (it stops everyone), then the person's. A call naming no person is held to the app's and the
  // total only.
  const deployment = limits.deployment;
  if (!deployment) return { allowed: true };
  if (
    deployment.totalMonthlySpendLimitMicroUsd !== null &&
    (usage.totalMonthlySpendMicroUsd ?? 0) >= deployment.totalMonthlySpendLimitMicroUsd
  ) {
    return { allowed: false, code: "total_monthly_spend_limit_exceeded", status: 429 };
  }
  if (usage.person) {
    if (usage.person.dailyCalls >= deployment.personDailyCallLimit) {
      return { allowed: false, code: "person_daily_call_limit_exceeded", status: 429 };
    }
    if (usage.person.monthlySpendMicroUsd >= deployment.personMonthlySpendLimitMicroUsd) {
      return { allowed: false, code: "person_monthly_spend_limit_exceeded", status: 429 };
    }
  }
  return { allowed: true };
}

function underPlan<T extends number | null>(chosen: T, plan: number | null): T | number {
  return plan !== null && (chosen === null || chosen > plan) ? plan : chosen;
}

const positiveInt = (v: number | null | undefined): number | null =>
  Number.isInteger(v) && (v as number) > 0 ? (v as number) : null;

/**
 * A row's value, else the plan's, else the backstop, and never above the plan. A malformed value is the
 * default, not a refusal.
 */
export function resolveDeploymentLimitsFromRow(
  row:
    | {
        personDailyCallLimit: number | null;
        personMonthlySpendLimitMicroUsd: number | null;
        totalMonthlySpendLimitMicroUsd: number | null;
      }
    | undefined,
  plan: PlanCeilings,
): DeploymentLimits {
  return {
    personDailyCallLimit: underPlan(
      positiveInt(row?.personDailyCallLimit) ?? plan.personDailyCallLimit ?? DEFAULT_PERSON_DAILY_CALL_LIMIT,
      plan.personDailyCallLimit,
    ),
    personMonthlySpendLimitMicroUsd: underPlan(
      positiveInt(row?.personMonthlySpendLimitMicroUsd) ??
        plan.personMonthlySpendLimitMicroUsd ??
        DEFAULT_PERSON_MONTHLY_SPEND_LIMIT_MICRO_USD,
      plan.personMonthlySpendLimitMicroUsd,
    ),
    totalMonthlySpendLimitMicroUsd: underPlan(
      positiveInt(row?.totalMonthlySpendLimitMicroUsd) ?? plan.totalMonthlySpendLimitMicroUsd,
      plan.totalMonthlySpendLimitMicroUsd,
    ),
    plan,
    configured: row !== undefined,
  };
}

export async function resolveDeploymentLimits(
  db: DbOrTx,
  plan: PlanCeilings = llmPlanCeilings(),
): Promise<DeploymentLimits> {
  const rows = await db
    .select({
      personDailyCallLimit: llmDeploymentLimits.personDailyCallLimit,
      personMonthlySpendLimitMicroUsd: llmDeploymentLimits.personMonthlySpendLimitMicroUsd,
      totalMonthlySpendLimitMicroUsd: llmDeploymentLimits.totalMonthlySpendLimitMicroUsd,
    })
    .from(llmDeploymentLimits)
    .where(eq(llmDeploymentLimits.id, "deployment"))
    .limit(1);
  return resolveDeploymentLimitsFromRow(rows[0], plan);
}

/**
 * Field by field: a malformed value becomes that field's default. The kill switch is honoured as long as it is
 * a real boolean, because turning a *disabled* app back on over another odd column spends money.
 */
export function resolveLimitsFromRow(
  row:
    | {
        enabled: boolean;
        /** Only an explicit false switches pictures off. */
        imagesEnabled?: boolean | null;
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
    imagesEnabled: row.imagesEnabled !== false,
    dailyCallLimit,
    monthlySpendLimitMicroUsd,
    configured: true,
    updatedAt: row.updatedAt,
  };
}

export async function resolveAppLimits(
  db: DbOrTx,
  app: AppId,
  plan: PlanCeilings = llmPlanCeilings(),
): Promise<AppLimits & { deployment: DeploymentLimits }> {
  const [rows, deployment] = await Promise.all([
    db
      .select({
        enabled: llmAppLimits.enabled,
        imagesEnabled: llmAppLimits.imagesEnabled,
        dailyCallLimit: llmAppLimits.dailyCallLimit,
        monthlySpendLimitMicroUsd: llmAppLimits.monthlySpendLimitMicroUsd,
        updatedAt: llmAppLimits.updatedAt,
      })
      .from(llmAppLimits)
      .where(eq(llmAppLimits.app, app))
      .limit(1),
    resolveDeploymentLimits(db, plan),
  ]);

  return { ...resolveLimitsFromRow(rows[0]), deployment };
}

export class AppLimitsRefused extends Error {
  readonly code: "invalid_daily_call_limit" | "invalid_monthly_spend_limit" | "above_plan_limit";
  constructor(
    code: "invalid_daily_call_limit" | "invalid_monthly_spend_limit" | "above_plan_limit",
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = "AppLimitsRefused";
  }
}

interface UpsertAppLimitsInput {
  app: AppId;
  enabled: boolean;
  dailyCallLimit: number | null;
  monthlySpendLimitMicroUsd: number | null;
  actorIdentityId: string | null;
}

/**
 * Audited **in the same transaction**. `SELECT` then `UPDATE`/`INSERT`, not `ON CONFLICT`, so the audit row
 * has the previous values.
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

export interface SetAppImagesInput {
  app: AppId;
  imagesEnabled: boolean;
  actorIdentityId: string | null;
}

/**
 * An app with no row gets one holding only this switch, its ceilings left to the defaults. Audited in the same
 * transaction. Whether the app is offered pictures at all is the caller's check (`offersImages` in
 * `readiness.ts`).
 */
export async function setAppImagesEnabled(db: Db, input: SetAppImagesInput): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: llmAppLimits.id, imagesEnabled: llmAppLimits.imagesEnabled })
      .from(llmAppLimits)
      .where(eq(llmAppLimits.app, input.app))
      .limit(1);
    const current = existing[0];
    if (current) {
      await tx
        .update(llmAppLimits)
        .set({ imagesEnabled: input.imagesEnabled, updatedAt: sql`now()` })
        .where(eq(llmAppLimits.id, current.id));
    } else {
      await tx.insert(llmAppLimits).values({ id: newId("lal"), app: input.app, imagesEnabled: input.imagesEnabled });
    }
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_app_limits.updated",
      entityType: "llm_app_limits",
      entityId: input.app,
      before: current ? { imagesEnabled: current.imagesEnabled } : null,
      after: { imagesEnabled: input.imagesEnabled },
    });
  });
}

interface UpsertDeploymentLimitsInput {
  /** `null` clears each back to its default (the plan's value, else the backstop; no total). */
  personDailyCallLimit: number | null;
  personMonthlySpendLimitMicroUsd: number | null;
  totalMonthlySpendLimitMicroUsd: number | null;
  actorIdentityId: string | null;
}

/**
 * Audited in the same transaction. A value above the plan's is refused (`above_plan_limit`): the read clamps
 * to it, so saving one would show a number that is not in force.
 */
export async function upsertDeploymentLimits(
  db: Db,
  input: UpsertDeploymentLimitsInput,
  plan: PlanCeilings = llmPlanCeilings(),
): Promise<void> {
  const fields = [
    ["personDailyCallLimit", "a person's calls per day", "invalid_daily_call_limit"],
    ["personMonthlySpendLimitMicroUsd", "a person's 30-day spend", "invalid_monthly_spend_limit"],
    ["totalMonthlySpendLimitMicroUsd", "the deployment's 30-day spend", "invalid_monthly_spend_limit"],
  ] as const;
  for (const [key, label, code] of fields) {
    const value = input[key];
    if (value === null) continue;
    if (!Number.isInteger(value) || value <= 0) {
      throw new AppLimitsRefused(code, `${label} must be a positive amount, or blank for the default.`);
    }
    const ceiling = plan[key];
    if (ceiling !== null && value > ceiling) {
      throw new AppLimitsRefused("above_plan_limit", `${label} cannot be raised above the plan's limit.`);
    }
  }

  await db.transaction(async (tx) => {
    const existing = await tx
      .select({
        personDailyCallLimit: llmDeploymentLimits.personDailyCallLimit,
        personMonthlySpendLimitMicroUsd: llmDeploymentLimits.personMonthlySpendLimitMicroUsd,
        totalMonthlySpendLimitMicroUsd: llmDeploymentLimits.totalMonthlySpendLimitMicroUsd,
      })
      .from(llmDeploymentLimits)
      .where(eq(llmDeploymentLimits.id, "deployment"))
      .limit(1);
    const after = {
      personDailyCallLimit: input.personDailyCallLimit,
      personMonthlySpendLimitMicroUsd: input.personMonthlySpendLimitMicroUsd,
      totalMonthlySpendLimitMicroUsd: input.totalMonthlySpendLimitMicroUsd,
    };
    await tx
      .insert(llmDeploymentLimits)
      .values({ id: "deployment", ...after })
      .onConflictDoUpdate({ target: llmDeploymentLimits.id, set: { ...after, updatedAt: sql`now()` } });
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "llm_deployment_limits.updated",
      entityType: "llm_deployment_limits",
      entityId: "deployment",
      before: existing[0] ?? null,
      after,
    });
  });
}
