import { describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "./usage";

/**
 * A minimal stand-in for the slice of Drizzle's chainable query builder this
 * module actually calls: `select().from().innerJoin().where().limit()`,
 * `insert().values()`, `update().set().where()`. Real-Postgres behavior
 * (the unique-violation-on-replay, the LEFT-join visibility of unresolved
 * rows) is exercised by `tests/integration/llm-usage.test.ts` instead — this
 * file is about the module's own control flow: ordering, best-effort finish,
 * attribution resolution.
 */
function fakeDb(options: {
  identityRows?: Array<{ orgId: string }>;
  insertImpl?: () => Promise<unknown>;
  updateImpl?: (set: Record<string, unknown>) => Promise<unknown>;
} = {}) {
  const insertValues = vi.fn((_values: Record<string, unknown>) =>
    options.insertImpl ? options.insertImpl() : Promise.resolve(),
  );
  const updateSet = vi.fn();
  const updateWhere = vi.fn(async (setArg: Record<string, unknown>) => {
    updateSet(setArg);
    return options.updateImpl ? options.updateImpl(setArg) : Promise.resolve();
  });

  const selectChain = {
    from: () => selectChain,
    innerJoin: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(options.identityRows ?? []),
  };

  const db = {
    select: () => selectChain,
    insert: () => ({ values: insertValues }),
    update: () => ({
      set: (setArg: Record<string, unknown>) => ({
        where: () => updateWhere(setArg),
      }),
    }),
  } as unknown as DbOrTx;

  return { db, insertValues, updateSet };
}

describe("beginUsage", () => {
  it("resolves org attribution before inserting, and marks it resolved", async () => {
    const { db, insertValues } = fakeDb({ identityRows: [{ orgId: "org_codefox" }] });

    const handle = await beginUsage(db, {
      app: "recall",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId: "usr_123",
      requestId: "req_abc",
    });

    expect(handle.id).toMatch(/^llu_/);
    expect(insertValues).toHaveBeenCalledTimes(1);
    const inserted = insertValues.mock.calls[0]![0] as Record<string, unknown>;
    expect(inserted.orgId).toBe("org_codefox");
    expect(inserted.attribution).toBe("resolved");
    expect(inserted.status).toBe("started");
    expect(inserted.requestId).toBe("req_abc");
  });

  it("proceeds with org_id=NULL and attribution=unresolved when there is no external user id", async () => {
    const { db, insertValues } = fakeDb({ identityRows: [] });

    const handle = await beginUsage(db, {
      app: "fennec",
      tier: "best",
      model: "claude-sonnet-5",
      externalUserId: null,
      requestId: "req_no_user",
    });

    expect(handle.id).toMatch(/^llu_/);
    const inserted = insertValues.mock.calls[0]![0] as Record<string, unknown>;
    expect(inserted.orgId).toBeNull();
    expect(inserted.attribution).toBe("unresolved");
  });

  it("proceeds with org_id=NULL and attribution=unresolved when the external user id has no app_identities mapping", async () => {
    const { db, insertValues } = fakeDb({ identityRows: [] });

    await beginUsage(db, {
      app: "recall",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId: "usr_unmapped",
      requestId: "req_unmapped",
    });

    const inserted = insertValues.mock.calls[0]![0] as Record<string, unknown>;
    expect(inserted.orgId).toBeNull();
    expect(inserted.attribution).toBe("unresolved");
  });

  it("raises DuplicateUsageRequestError on a unique violation, not the raw driver error", async () => {
    const uniqueViolation = { code: "23505", severity: "ERROR", constraint_name: "llm_usage_request_id_uq" };
    const { db } = fakeDb({
      identityRows: [],
      insertImpl: () => Promise.reject(uniqueViolation),
    });

    await expect(
      beginUsage(db, {
        app: "recall",
        tier: "fast",
        model: "claude-haiku-4-5",
        externalUserId: null,
        requestId: "req_replayed",
      }),
    ).rejects.toBeInstanceOf(DuplicateUsageRequestError);
  });

  it("re-throws a non-uniqueness insert failure unchanged", async () => {
    const otherError = new Error("connection reset");
    const { db } = fakeDb({ identityRows: [], insertImpl: () => Promise.reject(otherError) });

    await expect(
      beginUsage(db, {
        app: "recall",
        tier: "fast",
        model: "claude-haiku-4-5",
        externalUserId: null,
        requestId: "req_x",
      }),
    ).rejects.toBe(otherError);
  });
});

describe("finishUsage is best-effort", () => {
  it("writes cost + rate snapshot on success, computed from the current pricing table", async () => {
    const { db, updateSet } = fakeDb();

    await finishUsage(db, { id: "llu_test" }, "claude-sonnet-5", {
      status: "succeeded",
      usage: { inputTokens: 1000, outputTokens: 500, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const set = updateSet.mock.calls[0]![0] as Record<string, unknown>;
    expect(set.status).toBe("succeeded");
    expect(set.costMicroUsd).toBeGreaterThan(0);
    expect(set.inputRateMicroUsdPerMtok).toBe(2_000_000);
  });

  it("writes null cost fields (never 0) for a model pricing.ts does not recognize", async () => {
    const { db, updateSet } = fakeDb();

    await finishUsage(db, { id: "llu_test" }, "some-future-model", {
      status: "succeeded",
      usage: { inputTokens: 10, outputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const set = updateSet.mock.calls[0]![0] as Record<string, unknown>;
    expect(set.costMicroUsd).toBeNull();
  });

  it("writes status=failed and the coded error, never a raw provider body", async () => {
    const { db, updateSet } = fakeDb();

    await finishUsage(db, { id: "llu_test" }, "claude-sonnet-5", {
      status: "failed",
      errorCode: "anthropic_500",
    });

    const set = updateSet.mock.calls[0]![0] as Record<string, unknown>;
    expect(set.status).toBe("failed");
    expect(set.errorCode).toBe("anthropic_500");
    expect(set).not.toHaveProperty("costMicroUsd");
  });

  // A refused 2xx was billed: its spend stays on the failed row, so the
  // rolling ceiling (which sums every row's cost) counts it.
  it("keeps a refused answer's billed tokens and cost on the failed row", async () => {
    const { db, updateSet } = fakeDb();

    await finishUsage(db, { id: "llu_test" }, "claude-sonnet-5", {
      status: "failed",
      errorCode: "anthropic_refusal",
      usage: { inputTokens: 1000, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const set = updateSet.mock.calls[0]![0] as Record<string, unknown>;
    expect(set.status).toBe("failed");
    expect(set.inputTokens).toBe(1000);
    expect(set.costMicroUsd).toBeGreaterThan(0);
  });

  it("a forced update failure is swallowed — finishUsage never throws (attack: crash on record-keeping)", async () => {
    const { db } = fakeDb({ updateImpl: () => Promise.reject(new Error("db is down")) });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      finishUsage(db, { id: "llu_test" }, "claude-sonnet-5", {
        status: "succeeded",
        usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
      }),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
