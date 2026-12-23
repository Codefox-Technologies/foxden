import { describe, expect, it } from "vitest";
import type { Db, DbOrTx } from "@/db/client";
import {
  AppLimitsRefused,
  DEFAULT_DAILY_CALL_LIMIT,
  DEFAULT_LIMITS,
  DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
  DEFAULT_PERSON_DAILY_CALL_LIMIT,
  DEFAULT_PERSON_MONTHLY_SPEND_LIMIT_MICRO_USD,
  evaluateLimits,
  NO_PLAN,
  resolveAppLimits,
  resolveDeploymentLimitsFromRow,
  resolveLimitsFromRow,
  setAppImagesEnabled,
  upsertAppLimits,
  upsertDeploymentLimits,
} from "./limits";

const NO_USAGE = { dailyCalls: 0, monthlySpendMicroUsd: 0 };

describe("evaluateLimits — the kill switch", () => {
  it("refuses every call for a disabled app, however quiet it has been", () => {
    const decision = evaluateLimits({ ...DEFAULT_LIMITS, enabled: false }, NO_USAGE);
    expect(decision).toEqual({ allowed: false, code: "app_disabled", status: 403 });
  });

  it("refuses with 403, not 429 — retrying cannot help until a human re-enables", () => {
    const decision = evaluateLimits({ ...DEFAULT_LIMITS, enabled: false }, NO_USAGE);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.status).toBe(403);
  });

  it("outranks the ceilings — a disabled app under both limits is still refused", () => {
    const decision = evaluateLimits(
      { ...DEFAULT_LIMITS, enabled: false, monthlySpendLimitMicroUsd: 10_000_000 },
      { dailyCalls: 1, monthlySpendMicroUsd: 1 },
    );
    expect(decision).toMatchObject({ code: "app_disabled" });
  });
});

describe("evaluateLimits — the daily call ceiling", () => {
  it("allows a call below the ceiling", () => {
    expect(evaluateLimits(DEFAULT_LIMITS, { ...NO_USAGE, dailyCalls: 499 })).toEqual({
      allowed: true,
    });
  });

  it("refuses at the ceiling, not one call past it — the 501st call of a 500 cap", () => {
    expect(evaluateLimits(DEFAULT_LIMITS, { ...NO_USAGE, dailyCalls: 500 })).toEqual({
      allowed: false,
      code: "daily_call_limit_exceeded",
      status: 429,
    });
  });

  it("uses the configured ceiling rather than the default when one is set", () => {
    const limits = { ...DEFAULT_LIMITS, dailyCallLimit: 10, configured: true };
    expect(evaluateLimits(limits, { ...NO_USAGE, dailyCalls: 9 })).toEqual({ allowed: true });
    expect(evaluateLimits(limits, { ...NO_USAGE, dailyCalls: 10 })).toMatchObject({
      code: "daily_call_limit_exceeded",
    });
  });
});

describe("evaluateLimits — the 30-day spend ceiling", () => {
  const capped = { ...DEFAULT_LIMITS, monthlySpendLimitMicroUsd: 5_000_000, configured: true };

  it("allows spend below the cap", () => {
    expect(evaluateLimits(capped, { dailyCalls: 1, monthlySpendMicroUsd: 4_999_999 })).toEqual({
      allowed: true,
    });
  });

  it("refuses exactly at the cap, to the micro-dollar", () => {
    expect(evaluateLimits(capped, { dailyCalls: 1, monthlySpendMicroUsd: 5_000_000 })).toEqual({
      allowed: false,
      code: "monthly_spend_limit_exceeded",
      status: 429,
    });
  });

  it("caps an unconfigured app at the $100 default, refusing at exactly $100", () => {
    expect(DEFAULT_LIMITS.monthlySpendLimitMicroUsd).toBe(DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD);
    expect(
      evaluateLimits(DEFAULT_LIMITS, { dailyCalls: 1, monthlySpendMicroUsd: 99_999_999 }),
    ).toEqual({ allowed: true });
    expect(
      evaluateLimits(DEFAULT_LIMITS, { dailyCalls: 1, monthlySpendMicroUsd: 100_000_000 }),
    ).toEqual({ allowed: false, code: "monthly_spend_limit_exceeded", status: 429 });
  });

  it("reports the three refusals as distinct codes, never one generic one", () => {
    const codes = [
      evaluateLimits({ ...DEFAULT_LIMITS, enabled: false }, NO_USAGE),
      evaluateLimits(DEFAULT_LIMITS, { ...NO_USAGE, dailyCalls: 500 }),
      evaluateLimits(capped, { dailyCalls: 1, monthlySpendMicroUsd: 5_000_000 }),
    ].map((d) => (d.allowed ? "allowed" : d.code));
    expect(new Set(codes).size).toBe(3);
  });
});

describe("resolveLimitsFromRow falls back per field, never bricks an app", () => {
  it("returns the permissive defaults when no row exists", () => {
    expect(resolveLimitsFromRow(undefined)).toEqual(DEFAULT_LIMITS);
  });

  it("marks a real row as configured and keeps its values", () => {
    expect(
      resolveLimitsFromRow({
        enabled: true,
        dailyCallLimit: 25,
        monthlySpendLimitMicroUsd: 2_000_000,
        updatedAt: new Date(0),
      }),
    ).toMatchObject({ dailyCallLimit: 25, monthlySpendLimitMicroUsd: 2_000_000, configured: true });
  });

  it("resolves a configured row with a NULL spend limit to the $100 default, not uncapped", () => {
    expect(
      resolveLimitsFromRow({
        enabled: true,
        dailyCallLimit: 25,
        monthlySpendLimitMicroUsd: null,
        updatedAt: new Date(0),
      }),
    ).toMatchObject({
      monthlySpendLimitMicroUsd: DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
      configured: true,
    });
  });

  it("falls back to the default ceiling for a zero or negative daily limit", () => {
    for (const bad of [0, -5, 12.5]) {
      expect(
        resolveLimitsFromRow({
          enabled: true,
          dailyCallLimit: bad,
          monthlySpendLimitMicroUsd: null,
          updatedAt: new Date(0),
        }).dailyCallLimit,
      ).toBe(DEFAULT_DAILY_CALL_LIMIT);
    }
  });

  it("honours a disabled row even when another column is malformed — a bad ceiling must never re-enable a killed app (this is the failure that spends money)", () => {
    expect(
      resolveLimitsFromRow({
        enabled: false,
        dailyCallLimit: -1,
        monthlySpendLimitMicroUsd: -1,
        updatedAt: new Date(0),
      }).enabled,
    ).toBe(false);
  });
});

/** A minimal Drizzle stand-in: `.select().from().where().limit()` resolves to a row array. */
function fakeDb(rows: Array<Record<string, unknown>>): DbOrTx {
  const builder = {
    from: () => builder,
    where: () => builder,
    limit: () => Promise.resolve(rows),
  };
  return { select: () => builder } as unknown as DbOrTx;
}

describe("resolveAppLimits", () => {
  it("returns the defaults for an app with no configured row — an empty table changes nothing", async () => {
    expect(await resolveAppLimits(fakeDb([]), "recall", NO_PLAN)).toEqual({
      ...DEFAULT_LIMITS,
      deployment: resolveDeploymentLimitsFromRow(undefined, NO_PLAN),
    });
  });

  it("returns the configured row when one exists", async () => {
    const limits = await resolveAppLimits(
      fakeDb([
        {
          enabled: false,
          dailyCallLimit: 5,
          monthlySpendLimitMicroUsd: 1_000_000,
          updatedAt: new Date(0),
        },
      ]),
      "fennec",
      NO_PLAN,
    );
    expect(limits).toMatchObject({ enabled: false, dailyCallLimit: 5, configured: true });
  });
});

describe("upsertAppLimits validates before opening a transaction", () => {
  // Throws if the transaction is ever reached, which proves the validation happens first.
  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for a refused input");
    },
  } as unknown as Db;

  const base = {
    app: "recall" as const,
    enabled: true,
    dailyCallLimit: null,
    monthlySpendLimitMicroUsd: null,
    actorIdentityId: null,
  };

  it("refuses a non-positive daily call limit", async () => {
    await expect(upsertAppLimits(explodingDb, { ...base, dailyCallLimit: 0 })).rejects.toThrow(
      AppLimitsRefused,
    );
    await expect(upsertAppLimits(explodingDb, { ...base, dailyCallLimit: -3 })).rejects.toThrow(
      AppLimitsRefused,
    );
  });

  it("refuses a fractional daily call limit rather than silently truncating it", async () => {
    await expect(upsertAppLimits(explodingDb, { ...base, dailyCallLimit: 4.5 })).rejects.toThrow(
      AppLimitsRefused,
    );
  });

  it("refuses a non-positive spend cap — zero would be an ambiguous second spelling of disabled", async () => {
    await expect(
      upsertAppLimits(explodingDb, { ...base, monthlySpendLimitMicroUsd: 0 }),
    ).rejects.toThrow(AppLimitsRefused);
  });

  it("refuses a fractional micro-USD cap — the column is a bigint", async () => {
    await expect(
      upsertAppLimits(explodingDb, { ...base, monthlySpendLimitMicroUsd: 1_000.5 }),
    ).rejects.toThrow(AppLimitsRefused);
  });
});

describe("the pictures switch, an app's own beside its AI switch (studio review finding 15)", () => {
  it("is on when no row says otherwise, and off only when the row says off", () => {
    expect(DEFAULT_LIMITS.imagesEnabled).toBe(true);
    expect(resolveLimitsFromRow(undefined).imagesEnabled).toBe(true);
    const row = { enabled: true, dailyCallLimit: null, monthlySpendLimitMicroUsd: null, updatedAt: new Date(0) };
    expect(resolveLimitsFromRow(row).imagesEnabled).toBe(true);
    expect(resolveLimitsFromRow({ ...row, imagesEnabled: true }).imagesEnabled).toBe(true);
    expect(resolveLimitsFromRow({ ...row, imagesEnabled: false }).imagesEnabled).toBe(false);
  });

  it("is read with the rest of the app's limits", async () => {
    const limits = await resolveAppLimits(
      fakeDb([{ enabled: true, imagesEnabled: false, dailyCallLimit: null, monthlySpendLimitMicroUsd: null, updatedAt: new Date(0) }]),
      "library",
      NO_PLAN,
    );
    expect(limits).toMatchObject({ enabled: true, imagesEnabled: false });
  });

  function recordingDb(rows: Array<Record<string, unknown>>) {
    const writes: Array<{ op: string; values: Record<string, unknown> }> = [];
    const select = { from: () => select, where: () => select, limit: () => Promise.resolve(rows) };
    const tx = {
      select: () => select,
      update: () => ({ set: (values: Record<string, unknown>) => ({ where: () => (writes.push({ op: "update", values }), Promise.resolve()) }) }),
      insert: () => ({ values: (values: Record<string, unknown>) => (writes.push({ op: "insert", values }), Promise.resolve()) }),
    };
    const db = { transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as Db;
    return { db, writes };
  }

  it("turns an app's pictures off on its row, leaving its switch and ceilings, and audits it in the same transaction", async () => {
    const { db, writes } = recordingDb([{ id: "lal_1", imagesEnabled: true }]);
    await setAppImagesEnabled(db, { app: "library", imagesEnabled: false, actorIdentityId: "idn_owner" });
    expect(writes[0]).toMatchObject({ op: "update", values: { imagesEnabled: false } });
    expect(Object.keys(writes[0]!.values).sort()).toEqual(["imagesEnabled", "updatedAt"]);
    expect(writes[1]).toMatchObject({
      op: "insert",
      values: { action: "llm_app_limits.updated", entityId: "library", before: { imagesEnabled: true }, after: { imagesEnabled: false }, actorIdentityId: "idn_owner" },
    });
  });

  it("makes the app's row when it has none, with only the switch set", async () => {
    const { db, writes } = recordingDb([]);
    await setAppImagesEnabled(db, { app: "library", imagesEnabled: false, actorIdentityId: null });
    expect(writes[0]).toMatchObject({ op: "insert", values: { app: "library", imagesEnabled: false } });
    expect(writes[0]!.values).not.toHaveProperty("enabled");
  });
});

describe("the deployment's ceilings: each person across every app, and the whole server", () => {
  const deployment = resolveDeploymentLimitsFromRow(
    { personDailyCallLimit: 10, personMonthlySpendLimitMicroUsd: 5_000_000, totalMonthlySpendLimitMicroUsd: 50_000_000 },
    NO_PLAN,
  );
  const limits = { ...DEFAULT_LIMITS, deployment };
  const person = { dailyCalls: 0, monthlySpendMicroUsd: 0 };

  it("refuses a person at their daily calls, with a code of its own", () => {
    expect(evaluateLimits(limits, { ...NO_USAGE, person: { ...person, dailyCalls: 10 } })).toEqual({
      allowed: false,
      code: "person_daily_call_limit_exceeded",
      status: 429,
    });
    expect(evaluateLimits(limits, { ...NO_USAGE, person: { ...person, dailyCalls: 9 } }).allowed).toBe(true);
  });

  it("refuses a person at their 30-day spend, with a code of its own", () => {
    expect(evaluateLimits(limits, { ...NO_USAGE, person: { ...person, monthlySpendMicroUsd: 5_000_000 } })).toEqual({
      allowed: false,
      code: "person_monthly_spend_limit_exceeded",
      status: 429,
    });
  });

  it("holds a call that names nobody to the app's and the total only, however much its person would have spent", () => {
    expect(evaluateLimits(limits, { ...NO_USAGE, person: null }).allowed).toBe(true);
    expect(evaluateLimits(limits, { ...NO_USAGE, totalMonthlySpendMicroUsd: 50_000_000, person: null })).toEqual({
      allowed: false,
      code: "total_monthly_spend_limit_exceeded",
      status: 429,
    });
  });

  it("says the app's own refusal first: the person's number is not the reason an app at its ceiling is refused", () => {
    expect(
      evaluateLimits(limits, { dailyCalls: DEFAULT_LIMITS.dailyCallLimit, monthlySpendMicroUsd: 0, person: { ...person, dailyCalls: 10 } }),
    ).toMatchObject({ code: "daily_call_limit_exceeded" });
  });

  it("has a backstop for a person and no total when nothing is set", () => {
    expect(resolveDeploymentLimitsFromRow(undefined, NO_PLAN)).toMatchObject({
      personDailyCallLimit: DEFAULT_PERSON_DAILY_CALL_LIMIT,
      personMonthlySpendLimitMicroUsd: DEFAULT_PERSON_MONTHLY_SPEND_LIMIT_MICRO_USD,
      totalMonthlySpendLimitMicroUsd: null,
      configured: false,
    });
  });

  const plan = { personDailyCallLimit: 200, personMonthlySpendLimitMicroUsd: 20_000_000, totalMonthlySpendLimitMicroUsd: 80_000_000 };

  it("takes the plan's values as the defaults", () => {
    expect(resolveDeploymentLimitsFromRow(undefined, plan)).toMatchObject({
      personDailyCallLimit: 200,
      personMonthlySpendLimitMicroUsd: 20_000_000,
      totalMonthlySpendLimitMicroUsd: 80_000_000,
    });
  });

  it("lets a row lower the plan and never raise it, even one written before the plan came down", () => {
    expect(
      resolveDeploymentLimitsFromRow({ personDailyCallLimit: 50, personMonthlySpendLimitMicroUsd: 999_000_000, totalMonthlySpendLimitMicroUsd: 1_000_000 }, plan),
    ).toMatchObject({ personDailyCallLimit: 50, personMonthlySpendLimitMicroUsd: 20_000_000, totalMonthlySpendLimitMicroUsd: 1_000_000 });
  });

  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for a refused input");
    },
  } as unknown as Db;
  const none = { personDailyCallLimit: null, personMonthlySpendLimitMicroUsd: null, totalMonthlySpendLimitMicroUsd: null, actorIdentityId: null };

  it("refuses a value above the plan before opening a transaction", async () => {
    await expect(upsertDeploymentLimits(explodingDb, { ...none, totalMonthlySpendLimitMicroUsd: 80_000_001 }, plan)).rejects.toMatchObject({
      code: "above_plan_limit",
    });
    await expect(upsertDeploymentLimits(explodingDb, { ...none, personDailyCallLimit: 201 }, plan)).rejects.toMatchObject({
      code: "above_plan_limit",
    });
  });

  it("refuses a non-positive or fractional value", async () => {
    await expect(upsertDeploymentLimits(explodingDb, { ...none, personDailyCallLimit: 0 }, NO_PLAN)).rejects.toThrow(AppLimitsRefused);
    await expect(upsertDeploymentLimits(explodingDb, { ...none, personMonthlySpendLimitMicroUsd: 1.5 }, NO_PLAN)).rejects.toThrow(AppLimitsRefused);
  });
});
