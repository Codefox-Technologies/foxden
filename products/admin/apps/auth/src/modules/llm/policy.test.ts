import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import {
  clampMaxTokens,
  defaultClassifyRouting,
  defaultRouting,
  resolveClassifyRouting,
  resolveRouting,
  RoutingPolicyRefused,
  upsertRoutingPolicy,
} from "./policy";

describe("defaultRouting is a pure, hardcoded fallback", () => {
  /**
   * The cheap MODEL is what makes this tier cheap. The output ceiling is a
   * runaway guard, not a budget: callers send their own `maxTokens` and pay
   * only for tokens actually produced, so a low ceiling saves nothing and
   * merely truncates honest requests. At 1024 it silently cut Sidecar's
   * observer (asks 2800) and Arctic's recap (asks 1500) mid-JSON, which
   * reaches the caller as unparseable output rather than as a budget problem.
   */
  it("routes the fast tier to a cheap, fast model with room for structured output", () => {
    expect(defaultRouting("recall", "fast")).toEqual({
      model: "claude-haiku-4-5",
      maxOutputTokens: 4096,
    });
  });

  it("routes the best tier to a stronger model with a larger cap", () => {
    // Arctic's note enhancement asks for 8192 and documents that it has "the
    // full 8192-token output budget to itself"; a 4096 ceiling silently halved
    // it and cost long meetings the tail of their notes.
    expect(defaultRouting("fennec", "best")).toEqual({
      model: "claude-sonnet-5",
      maxOutputTokens: 8192,
    });
  });

  it("is the same answer for every app — this layer never brands by app", () => {
    expect(defaultRouting("recall", "fast")).toEqual(defaultRouting("pulse", "fast"));
    expect(defaultRouting("management", "best")).toEqual(defaultRouting("fennec", "best"));
  });
});

describe("realtime tier", () => {
  it("routes realtime to the fast model with a card-sized runaway ceiling", () => {
    expect(defaultRouting("recall", "realtime")).toEqual({
      model: "claude-haiku-4-5",
      maxOutputTokens: 1024,
    });
  });
});

describe("clampMaxTokens clamps rather than rejects", () => {
  it("passes a value within range through unchanged", () => {
    expect(clampMaxTokens(500, 1024)).toBe(500);
  });

  it("clamps a request over the cap down to the cap, never throws", () => {
    expect(clampMaxTokens(999_999, 1024)).toBe(1024);
  });

  it("clamps a non-positive request up to 1, never down to 0 or negative", () => {
    expect(clampMaxTokens(0, 1024)).toBe(1);
    expect(clampMaxTokens(-50, 1024)).toBe(1);
  });

  it("truncates a fractional request rather than rounding up over the cap", () => {
    expect(clampMaxTokens(100.9, 1024)).toBe(100);
  });

  it("treats a non-finite request as the cap, never throws or returns NaN", () => {
    expect(clampMaxTokens(Number.NaN, 1024)).toBe(1024);
    expect(clampMaxTokens(Number.POSITIVE_INFINITY, 1024)).toBe(1024);
  });
});

/**
 * A minimal stand-in for the slice of Drizzle's chainable query builder
 * `resolveRouting` actually calls — `.select().from().where().limit()`
 * resolving to a row array. Exercising the fallback behavior does not need a
 * real Postgres connection; only the DB-backed integration suite
 * (`tests/integration/llm-queries.test.ts`) needs one.
 */
function fakeDb(rows: Array<Record<string, unknown>>): DbOrTx {
  const builder = {
    from: () => builder,
    where: () => builder,
    limit: () => Promise.resolve(rows),
  };
  return { select: () => builder } as unknown as DbOrTx;
}

describe("upsertRoutingPolicy refuses a model pricing.ts does not know (attack: typo'd/unpriced model committed as policy)", () => {
  // A `db` that would blow up if `upsertRoutingPolicy` ever tried to use it —
  // proving the model check happens before any transaction is opened.
  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for a refused model");
    },
  } as unknown as Db;

  it("refuses an unknown model id", async () => {
    await expect(
      upsertRoutingPolicy(explodingDb, {
        app: "recall",
        tier: "fast",
        model: "claude-made-up-model",
        maxOutputTokens: 512,
        actorIdentityId: null,
      }),
    ).rejects.toThrow(RoutingPolicyRefused);
  });

  it("refuses a typo of a real model id", async () => {
    await expect(
      upsertRoutingPolicy(explodingDb, {
        app: "recall",
        tier: "fast",
        model: "claude-sonet-5",
        maxOutputTokens: 512,
        actorIdentityId: null,
      }),
    ).rejects.toThrow(/not in pricing.ts/);
  });
});

/**
 * Production holds ONE vendor key while `pricing.ts` knows seven vendors'
 * models, so "saved a model this box cannot reach" is the routine mistake, not
 * the exotic one — and it is invisible until the first gateway call 503s with
 * `gateway_not_configured`. The console's "— key not set" optgroup label is a
 * hint an operator can ignore; these pin the gate that cannot be.
 */
describe("upsertRoutingPolicy refuses a model whose vendor has no key on this deployment", () => {
  // Only the vars `env()` requires, plus the vendor keys these tests vary. A
  // key set here is a made-up string that never leaves the process: the guard
  // reads presence, never the value.
  const ENV_KEYS = [
    "DATABASE_URL",
    "APP_SECRET",
    "HOME_ORG_ID",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "LLM_GATEWAY_DISABLED",
  ];
  let saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.DATABASE_URL = "postgres://auth:auth@localhost:5432/codefox_auth";
    process.env.APP_SECRET = "0123456789abcdef0123456789abcdef";
    process.env.HOME_ORG_ID = "org_codefox";
    // The production shape: Anthropic only.
    process.env.ANTHROPIC_API_KEY = "sk-test-not-a-real-key";
    resetEnvCacheForTests();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetEnvCacheForTests();
  });

  // Would blow up if the guard let the write through — proving the refusal
  // happens before any transaction is opened.
  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for an unreachable vendor");
    },
  } as unknown as Db;

  const committingDb = { transaction: async () => {} } as unknown as Db;

  it("refuses a priced model whose vendor key is unset, naming the variable to set", async () => {
    await expect(
      upsertRoutingPolicy(explodingDb, {
        app: "recall",
        tier: "best",
        model: "gemini-2.5-pro",
        maxOutputTokens: 8192,
        actorIdentityId: null,
      }),
    ).rejects.toThrow(
      // Exact, because both halves matter: the env var name is the operator's
      // next action, and an exact match is also what proves no key VALUE is
      // ever in a refusal an operator (or a log) can read.
      new RoutingPolicyRefused(
        "provider_not_configured",
        "gemini-2.5-pro needs GEMINI_API_KEY on this deployment.",
      ),
    );
  });

  it("allows a model whose vendor key IS set", async () => {
    await expect(
      upsertRoutingPolicy(committingDb, {
        app: "recall",
        tier: "best",
        model: "claude-sonnet-5",
        maxOutputTokens: 8192,
        actorIdentityId: null,
      }),
    ).resolves.toBeUndefined();
  });

  // What "why don't we have sonnet 5.5" asked for: both new models can be
  // saved on every chat tier with the one key production holds.
  it.each([
    ["claude-sonnet-5-5", "fast"],
    ["claude-sonnet-5-5", "best"],
    ["claude-sonnet-5-5", "realtime"],
    ["claude-haiku-5-5", "fast"],
    ["claude-haiku-5-5", "best"],
    ["claude-haiku-5-5", "realtime"],
  ] as const)("allows %s on the %s tier with ANTHROPIC_API_KEY set", async (model, tier) => {
    await expect(
      upsertRoutingPolicy(committingDb, { app: "corsac", tier, model, maxOutputTokens: 4096, actorIdentityId: null }),
    ).resolves.toBeUndefined();
  });

  it("allows that vendor's models once its key appears", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key";
    resetEnvCacheForTests();
    await expect(
      upsertRoutingPolicy(committingDb, {
        app: "recall",
        tier: "best",
        model: "gemini-2.5-pro",
        maxOutputTokens: 8192,
        actorIdentityId: null,
      }),
    ).resolves.toBeUndefined();
  });

  it("still allows a keyed vendor while the estate-wide kill switch is on", async () => {
    // `configuredProviders()` reports NOTHING while `LLM_GATEWAY_DISABLED` is
    // set, so a guard built on it would refuse this write with
    // "claude-sonnet-5 needs ANTHROPIC_API_KEY" — while that key is right
    // there. The operator's next action would then be a credential rotation
    // mid-incident that changes nothing. The switch stops CALLS; it says
    // nothing about which keys this box holds, so editing routing under it
    // (to be correct when the gateway comes back) stays allowed.
    process.env.LLM_GATEWAY_DISABLED = "1";
    resetEnvCacheForTests();
    await expect(
      upsertRoutingPolicy(committingDb, {
        app: "recall",
        tier: "best",
        model: "claude-sonnet-5",
        maxOutputTokens: 8192,
        actorIdentityId: null,
      }),
    ).resolves.toBeUndefined();
  });

  it("still refuses an unkeyed vendor while the kill switch is on", async () => {
    // The other half: the switch must not become a way to save a route this
    // box can never serve once the switch comes back off.
    process.env.LLM_GATEWAY_DISABLED = "1";
    resetEnvCacheForTests();
    await expect(
      upsertRoutingPolicy(explodingDb, {
        app: "recall",
        tier: "best",
        model: "gemini-2.5-pro",
        maxOutputTokens: 8192,
        actorIdentityId: null,
      }),
    ).rejects.toThrow(
      new RoutingPolicyRefused(
        "provider_not_configured",
        "gemini-2.5-pro needs GEMINI_API_KEY on this deployment.",
      ),
    );
  });

  it("leaves the READ path alone: an already-saved row for an unreachable vendor still resolves", async () => {
    // This is exactly the state an operator has to be able to SEE in order to
    // fix it. Refusing it here would blank the row the usage page is showing.
    const result = await resolveRouting(
      fakeDb([{ model: "gemini-2.5-pro", maxOutputTokens: 8192 }]),
      "recall",
      "best",
    );
    expect(result).toEqual({ model: "gemini-2.5-pro", maxOutputTokens: 8192 });
  });
});

describe("resolveRouting falls back on a missing or malformed row", () => {
  it("falls back to defaultRouting when no policy row exists", async () => {
    const result = await resolveRouting(fakeDb([]), "recall", "fast");
    expect(result).toEqual(defaultRouting("recall", "fast"));
  });

  it("uses the policy row when it is well-formed", async () => {
    const result = await resolveRouting(
      fakeDb([{ model: "claude-opus-5", maxOutputTokens: 2048 }]),
      "recall",
      "best",
    );
    expect(result).toEqual({ model: "claude-opus-5", maxOutputTokens: 2048 });
  });

  it("falls back when the row's model is blank (attack: policy row wiped to empty string)", async () => {
    const result = await resolveRouting(
      fakeDb([{ model: "", maxOutputTokens: 2048 }]),
      "fennec",
      "best",
    );
    expect(result).toEqual(defaultRouting("fennec", "best"));
  });

  it("falls back when the row's cap is zero or negative", async () => {
    expect(
      await resolveRouting(fakeDb([{ model: "claude-opus-5", maxOutputTokens: 0 }]), "fennec", "best"),
    ).toEqual(defaultRouting("fennec", "best"));
    expect(
      await resolveRouting(
        fakeDb([{ model: "claude-opus-5", maxOutputTokens: -10 }]),
        "fennec",
        "best",
      ),
    ).toEqual(defaultRouting("fennec", "best"));
  });

  it("falls back when the row's cap is not an integer", async () => {
    const result = await resolveRouting(
      fakeDb([{ model: "claude-opus-5", maxOutputTokens: 12.5 }]),
      "fennec",
      "best",
    );
    expect(result).toEqual(defaultRouting("fennec", "best"));
  });
});

/**
 * The `decide` tier is TypeSafe's Jev and nothing else, and no chat tier may
 * ever resolve to it. `llm_routing_policy` is one table for both, so the
 * guard is on the model's provider KIND at both ends: refused on write, and
 * fallen back from on read (a hand-run UPDATE can bypass the write gate).
 */
describe("decide tier routing", () => {
  it("defaults decide to jev-1.13.0 for every app", () => {
    expect(defaultClassifyRouting("recall", "decide")).toEqual({ model: "jev-1.13.0" });
    expect(defaultClassifyRouting("fennec", "decide")).toEqual(defaultClassifyRouting("recall", "decide"));
  });

  it("uses a well-formed decide row that names a classifier", async () => {
    expect(await resolveClassifyRouting(fakeDb([{ model: "jev-1.13.0", maxOutputTokens: 1 }]), "recall", "decide")).toEqual({
      model: "jev-1.13.0",
    });
  });

  it("falls back when no decide row exists", async () => {
    expect(await resolveClassifyRouting(fakeDb([]), "recall", "decide")).toEqual(defaultClassifyRouting("recall", "decide"));
  });

  it("falls back when a decide row names a chat model (attack: classify body sent to a chat vendor)", async () => {
    expect(
      await resolveClassifyRouting(fakeDb([{ model: "claude-haiku-4-5", maxOutputTokens: 1024 }]), "recall", "decide"),
    ).toEqual(defaultClassifyRouting("recall", "decide"));
  });

  it("falls back when a decide row names an unknown model", async () => {
    expect(await resolveClassifyRouting(fakeDb([{ model: "jev-9", maxOutputTokens: 1 }]), "recall", "decide")).toEqual(
      defaultClassifyRouting("recall", "decide"),
    );
  });

  it("falls back when a chat row names a classifier (attack: completeText routed to Jev)", async () => {
    for (const tier of ["fast", "best", "realtime"] as const) {
      expect(await resolveRouting(fakeDb([{ model: "jev-1.13.0", maxOutputTokens: 1024 }]), "recall", tier)).toEqual(
        defaultRouting("recall", tier),
      );
    }
  });

  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for a mismatched tier");
    },
  } as unknown as Db;

  it("refuses to save a classifier model on a chat tier", async () => {
    await expect(
      upsertRoutingPolicy(explodingDb, { app: "recall", tier: "realtime", model: "jev-1.13.0", maxOutputTokens: 1024, actorIdentityId: null }),
    ).rejects.toThrow(new RoutingPolicyRefused("invalid_model", "jev-1.13.0 is a classifier; it can only serve the decide tier."));
  });

  it("refuses to save a chat model on the decide tier", async () => {
    await expect(
      upsertRoutingPolicy(explodingDb, { app: "recall", tier: "decide", model: "claude-haiku-4-5", maxOutputTokens: 1, actorIdentityId: null }),
    ).rejects.toThrow(new RoutingPolicyRefused("invalid_model", "claude-haiku-4-5 is a chat model; the decide tier needs a classifier."));
  });
});
