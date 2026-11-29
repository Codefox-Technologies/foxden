import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The audio tiers' routing against real Postgres: migration
 * 0032's seeds keep production where it was, the console's writer stores and
 * audits an audio route like a chat one, the reader resolves it, and a chat
 * model is refused on an audio tier.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

// `upsertRoutingPolicy` refuses a model whose vendor has no key here. Never
// reaches a vendor: no integration test makes a gateway call.
process.env.GROQ_API_KEY ??= "integration-test-groq-key";

describe("migration 0032: the seeded audio routes", () => {
  it("routes cape's transcribe and speak, and fennec's transcribe, to the models they pinned", async () => {
    const { resetEnvCacheForTests } = await import("@/config/env");
    resetEnvCacheForTests();
    const { db } = await import("@/db/client");
    const { resolveAudioRouting } = await import("@/modules/llm/audio-routing");
    expect(await resolveAudioRouting(db, "cape", "transcribe")).toEqual({ model: "whisper-large-v3-turbo" });
    expect(await resolveAudioRouting(db, "cape", "speak")).toEqual({ model: "canopylabs/orpheus-v1-english" });
    expect(await resolveAudioRouting(db, "fennec", "transcribe")).toEqual({ model: "whisper-large-v3-turbo" });
  });

  it("lists them in the console's routing table", async () => {
    const { db } = await import("@/db/client");
    const { listRoutingPolicy } = await import("@/modules/llm/policy");
    const rows = (await listRoutingPolicy(db)).map((r) => `${r.app}/${r.tier}=${r.model}`);
    expect(rows).toEqual(expect.arrayContaining([
      "cape/transcribe=whisper-large-v3-turbo",
      "cape/speak=canopylabs/orpheus-v1-english",
      "fennec/transcribe=whisper-large-v3-turbo",
    ]));
  });
});

describe("routing an audio tier from the console", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let drizzle: typeof import("drizzle-orm");
  let policy: typeof import("@/modules/llm/policy");
  let audio: typeof import("@/modules/llm/audio-routing");

  beforeAll(async () => {
    (await import("@/config/env")).resetEnvCacheForTests();
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    drizzle = await import("drizzle-orm");
    policy = await import("@/modules/llm/policy");
    audio = await import("@/modules/llm/audio-routing");
  });

  const pulseRows = () => drizzle.and(
    drizzle.eq(schema.llmRoutingPolicy.app, "pulse"),
    drizzle.inArray(schema.llmRoutingPolicy.tier, ["transcribe", "speak"]),
  );

  afterAll(async () => {
    await db.delete(schema.llmRoutingPolicy).where(pulseRows());
    await db.delete(schema.auditLog).where(drizzle.inArray(schema.auditLog.entityId, ["pulse:transcribe", "pulse:speak"]));
  });

  it("resolves the default before any row, then the saved row, and audits the write", async () => {
    expect(await audio.resolveAudioRouting(db, "pulse", "transcribe")).toEqual(audio.defaultAudioRouting("pulse", "transcribe"));

    for (const [tier, model] of [["transcribe", "whisper-large-v3-turbo"], ["speak", "canopylabs/orpheus-v1-english"]] as const) {
      await policy.upsertRoutingPolicy(db, { app: "pulse", tier, model, maxOutputTokens: audio.AUDIO_ROUTE_MAX_OUTPUT_TOKENS, actorIdentityId: null });
      expect(await audio.resolveAudioRouting(db, "pulse", tier)).toEqual({ model });
    }
    const audits = await db.select({ entityId: schema.auditLog.entityId, action: schema.auditLog.action }).from(schema.auditLog)
      .where(drizzle.inArray(schema.auditLog.entityId, ["pulse:transcribe", "pulse:speak"]));
    expect(audits.map((a) => `${a.action} ${a.entityId}`).sort()).toEqual([
      "llm_routing_policy.updated pulse:speak",
      "llm_routing_policy.updated pulse:transcribe",
    ]);
  });

  it("refuses a chat model on an audio tier and writes nothing (attack: call audio routed to a chat vendor)", async () => {
    await expect(policy.upsertRoutingPolicy(db, { app: "pulse", tier: "transcribe", model: "claude-haiku-4-5", maxOutputTokens: 1, actorIdentityId: null }))
      .rejects.toBeInstanceOf(policy.RoutingPolicyRefused);
    await expect(policy.upsertRoutingPolicy(db, { app: "pulse", tier: "speak", model: "whisper-large-v3-turbo", maxOutputTokens: 1, actorIdentityId: null }))
      .rejects.toBeInstanceOf(policy.RoutingPolicyRefused);
    expect(await audio.resolveAudioRouting(db, "pulse", "transcribe")).toEqual({ model: "whisper-large-v3-turbo" });
    expect(await audio.resolveAudioRouting(db, "pulse", "speak")).toEqual({ model: "canopylabs/orpheus-v1-english" });
  });

  it("falls back to the default once the row is reset", async () => {
    expect(await policy.clearRoutingPolicy(db, { app: "pulse", tier: "speak", actorIdentityId: null })).toBe(true);
    expect(await audio.resolveAudioRouting(db, "pulse", "speak")).toEqual(audio.defaultAudioRouting("pulse", "speak"));
  });
});
