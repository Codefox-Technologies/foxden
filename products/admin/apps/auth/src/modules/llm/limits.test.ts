import { describe, expect, it } from "vitest";
import type { Db, DbOrTx } from "@/db/client";
import {
  AppLimitsRefused,
  DEFAULT_DAILY_CALL_LIMIT,
  DEFAULT_LIMITS,
  DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
  evaluateLimits,
  resolveAppLimits,
  resolveLimitsFromRow,
  upsertAppLimits,
} from "./limits";

/** No usage at all — the baseline every "is this ceiling enforced" case
 *  deviates from in exactly one dimension. */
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

/** The same minimal Drizzle stand-in `policy.test.ts` uses — `.select().from()
 *  .where().limit()` resolving to a row array. */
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
    expect(await resolveAppLimits(fakeDb([]), "recall")).toEqual(DEFAULT_LIMITS);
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
    );
    expect(limits).toMatchObject({ enabled: false, dailyCallLimit: 5, configured: true });
  });
});

describe("upsertAppLimits validates before opening a transaction", () => {
  // A `db` that throws if the transaction is ever reached — proving the
  // validation below happens first, same shape as policy.test.ts.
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
