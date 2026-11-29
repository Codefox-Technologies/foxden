import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { resetEnvCacheForTests } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import {
  AUDIO_ROUTE_MAX_OUTPUT_TOKENS,
  audioModelProvider,
  audioRoutingCheck,
  defaultAudioRouting,
  isAudioTier,
  resolveAudioRouting,
} from "./audio-routing";
import { RoutingPolicyRefused, upsertRoutingPolicy } from "./policy";
import { isSpeechVoice, speechVoices } from "./pricing";

/**
 * The audio tiers route the way the chat tiers do — per (app, tier), with a
 * built-in default — but only ever among their own kind of model: a chat
 * model cannot transcribe, a voice cannot chat, and neither side can be
 * written onto the other (product owner: "everything is done in
 * Admin").
 */

/** The `.select().from().where().limit()` slice `resolveAudioRouting` calls. */
function fakeDb(rows: Array<Record<string, unknown>>): DbOrTx {
  const builder = { from: () => builder, where: () => builder, limit: () => Promise.resolve(rows) };
  return { select: () => builder } as unknown as DbOrTx;
}

describe("defaultAudioRouting — what an app with no row gets", () => {
  it("is Whisper large v3 turbo for transcribe and Orpheus for speak, for every app — models Admin prices", () => {
    for (const app of APP_IDS) {
      expect(defaultAudioRouting(app, "transcribe")).toEqual({ model: "whisper-large-v3-turbo" });
      expect(defaultAudioRouting(app, "speak")).toEqual({ model: "canopylabs/orpheus-v1-english" });
    }
    expect(audioModelProvider("transcribe", defaultAudioRouting("cape", "transcribe").model)).toBe("groq");
    expect(audioModelProvider("speak", defaultAudioRouting("cape", "speak").model)).toBe("groq");
  });

  it("knows its two tiers and nothing else", () => {
    expect(["transcribe", "speak"].every(isAudioTier)).toBe(true);
    expect(["fast", "best", "realtime", "decide", "constructor"].some(isAudioTier)).toBe(false);
  });
});

describe("resolveAudioRouting — the operator's row, or the default", () => {
  it("resolves transcribe and speak from their rows", async () => {
    expect(await resolveAudioRouting(fakeDb([{ model: "whisper-large-v3-turbo" }]), "fennec", "transcribe")).toEqual({ model: "whisper-large-v3-turbo" });
    expect(await resolveAudioRouting(fakeDb([{ model: "canopylabs/orpheus-v1-english" }]), "cape", "speak")).toEqual({ model: "canopylabs/orpheus-v1-english" });
  });

  it("falls back with no row", async () => {
    expect(await resolveAudioRouting(fakeDb([]), "pampas", "transcribe")).toEqual(defaultAudioRouting("pampas", "transcribe"));
    expect(await resolveAudioRouting(fakeDb([]), "pampas", "speak")).toEqual(defaultAudioRouting("pampas", "speak"));
  });

  it("falls back from a row a hand edit pointed at the wrong kind (attack: call audio sent to a chat vendor)", async () => {
    for (const model of ["claude-sonnet-5", "jev-1.13.0", "canopylabs/orpheus-v1-english", "", "constructor"]) {
      expect(await resolveAudioRouting(fakeDb([{ model }]), "cape", "transcribe")).toEqual(defaultAudioRouting("cape", "transcribe"));
    }
    for (const model of ["claude-haiku-4-5", "whisper-large-v3-turbo"]) {
      expect(await resolveAudioRouting(fakeDb([{ model }]), "cape", "speak")).toEqual(defaultAudioRouting("cape", "speak"));
    }
  });
});

describe("audioRoutingCheck — which models an audio tier may be routed to", () => {
  it("says nothing about a chat or classifier tier (their own checks apply)", () => {
    for (const tier of ["fast", "best", "realtime", "decide"]) expect(audioRoutingCheck(tier, "whisper-large-v3-turbo")).toBeNull();
  });

  it("accepts each tier's own kind with its vendor, and refuses the rest by name", () => {
    expect(audioRoutingCheck("transcribe", "whisper-large-v3-turbo")).toEqual({ provider: "groq" });
    expect(audioRoutingCheck("speak", "canopylabs/orpheus-v1-english")).toEqual({ provider: "groq" });
    expect(audioRoutingCheck("transcribe", "claude-sonnet-5")).toEqual({ refusal: "claude-sonnet-5 is not a transcription model; the transcribe tier routes only to one." });
    expect(audioRoutingCheck("speak", "whisper-large-v3-turbo")).toEqual({ refusal: "whisper-large-v3-turbo is not a speech model; the speak tier routes only to one." });
  });
});

describe("the voices a speech model offers come from Admin", () => {
  it("labels Orpheus's six voices, Hannah first (a new AI prompt's default), and allowlists exactly those", () => {
    const voices = speechVoices("canopylabs/orpheus-v1-english");
    expect(voices.map((v) => v.id)).toEqual(["hannah", "diana", "autumn", "austin", "daniel", "troy"]);
    expect(voices[0]).toEqual({ id: "hannah", label: "Hannah (female)" });
    expect(voices.every((v) => isSpeechVoice("canopylabs/orpheus-v1-english", v.id))).toBe(true);
    expect(speechVoices("whisper-large-v3-turbo")).toEqual([]);
  });
});

describe("upsertRoutingPolicy on the audio tiers", () => {
  const ENV_KEYS = ["DATABASE_URL", "APP_SECRET", "HOME_ORG_ID", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "LLM_GATEWAY_DISABLED"];
  let saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.DATABASE_URL = "postgres://auth:auth@localhost:5432/codefox_auth";
    process.env.APP_SECRET = "0123456789abcdef0123456789abcdef";
    process.env.HOME_ORG_ID = "org_codefox";
    process.env.ANTHROPIC_API_KEY = "sk-test-not-a-real-key";
    process.env.GROQ_API_KEY = "gsk-test-not-a-real-key";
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

  const explodingDb = {
    transaction: () => {
      throw new Error("must not reach the transaction for a refused audio route");
    },
  } as unknown as Db;
  const committingDb = { transaction: async () => {} } as unknown as Db;
  const write = (db: Db, tier: "transcribe" | "speak" | "fast", model: string) =>
    upsertRoutingPolicy(db, { app: "cape", tier, model, maxOutputTokens: AUDIO_ROUTE_MAX_OUTPUT_TOKENS, actorIdentityId: null });

  it("saves a transcription model on transcribe and a speech model on speak", async () => {
    await expect(write(committingDb, "transcribe", "whisper-large-v3-turbo")).resolves.toBeUndefined();
    await expect(write(committingDb, "speak", "canopylabs/orpheus-v1-english")).resolves.toBeUndefined();
  });

  it("refuses a chat model on either audio tier, before any transaction (attack: call audio routed to a chat vendor)", async () => {
    await expect(write(explodingDb, "transcribe", "claude-sonnet-5")).rejects.toThrow(
      new RoutingPolicyRefused("invalid_model", "claude-sonnet-5 is not a transcription model; the transcribe tier routes only to one."),
    );
    await expect(write(explodingDb, "speak", "claude-haiku-4-5")).rejects.toThrow(RoutingPolicyRefused);
    await expect(write(explodingDb, "transcribe", "jev-1.13.0")).rejects.toThrow(RoutingPolicyRefused);
  });

  it("refuses the other audio kind, and an audio model on a chat tier", async () => {
    await expect(write(explodingDb, "transcribe", "canopylabs/orpheus-v1-english")).rejects.toThrow(/not a transcription model/);
    await expect(write(explodingDb, "speak", "whisper-large-v3-turbo")).rejects.toThrow(/not a speech model/);
    await expect(write(explodingDb, "fast", "whisper-large-v3-turbo")).rejects.toThrow(/not in pricing.ts/);
  });

  it("refuses an audio model whose vendor key is unset here, naming the variable", async () => {
    delete process.env.GROQ_API_KEY;
    resetEnvCacheForTests();
    await expect(write(explodingDb, "transcribe", "whisper-large-v3-turbo")).rejects.toThrow(
      new RoutingPolicyRefused("provider_not_configured", "whisper-large-v3-turbo needs GROQ_API_KEY on this deployment."),
    );
  });
});
