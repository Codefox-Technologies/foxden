import { afterEach, describe, expect, it, vi } from "vitest";

// The real schema and helpers; only the cached `env()` the modules read is swapped, so each case can switch the
// playground on and off without a process restart.
const fakeEnv = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/config/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/config/env")>();
  type E = Parameters<typeof real.codefoxAuthConfig>[0];
  // The three door readers default to the module's own `env()`, which a mock of the export cannot reach.
  return {
    ...real,
    env: () => fakeEnv.value,
    codefoxAuthConfig: (e?: E) => real.codefoxAuthConfig(e ?? (fakeEnv.value as unknown as E)),
    googleOidcConfig: (e?: E) => real.googleOidcConfig(e ?? (fakeEnv.value as unknown as E)),
    entraConfig: (e?: E) => real.entraConfig(e ?? (fakeEnv.value as unknown as E)),
  };
});

import type { LlmClient } from "@codefox/shared/ai";
import { apiError } from "@/lib/api/errors";
import { meteredLlmClient } from "@/lib/ai/usage";
import { signInDoors } from "@/lib/auth/codefox";
import { parseEnv } from "@/lib/config/env";
import { InvalidStateError } from "@/lib/documents/service";
import {
  assertSendToSelf,
  playground,
  PUBLIC_ARTIFACT_REFUSAL,
  PlaygroundRefusalError,
  refuseOnPlayground,
  SEND_TO_SELF_REFUSAL,
} from "./playground";

const base = {
  DATABASE_URL: "postgres://x/y",
  APP_SECRET: "a".repeat(32),
  BASE_URL: "https://203.0.113.212:8442",
  ORG_NAME: "Foxden playground",
  EMAIL_BACKEND: "none",
  ALLOWED_EMAIL_DOMAINS: "codefox.ai",
};
const PLAYGROUND = {
  ...base,
  PLAYGROUND_MODE: "on",
  PLAYGROUND_RETENTION_DAYS: "14",
  PLAYGROUND_AI_DAILY_LIMIT: "20",
  CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/playground",
  SEED_OWNER_EMAIL: "operator@codefox.ai",
};

const on = () => (fakeEnv.value = parseEnv(PLAYGROUND) as unknown as Record<string, unknown>);
const off = () => (fakeEnv.value = parseEnv(base) as unknown as Record<string, unknown>);

afterEach(() => off());

describe("PLAYGROUND_MODE at boot", () => {
  it("unset is every other install, exactly as before", () => {
    const e = parseEnv(base);
    expect(e.PLAYGROUND_MODE).toBeUndefined();
    expect(playground(e)).toBeNull();
    // A blank line from compose (`${VAR:-}`) is unset too.
    expect(playground(parseEnv({ ...base, PLAYGROUND_MODE: "" }))).toBeNull();
  });

  it("refuses to boot without each required key, naming it", () => {
    for (const key of ["PLAYGROUND_RETENTION_DAYS", "PLAYGROUND_AI_DAILY_LIMIT", "CODEFOX_AUTH_ISSUER", "SEED_OWNER_EMAIL"]) {
      const { [key as keyof typeof PLAYGROUND]: _gone, ...rest } = PLAYGROUND;
      expect(() => parseEnv(rest), key).toThrow(new RegExp(`PLAYGROUND_MODE=on needs ${key}`));
    }
  });

  it("refuses every integration that would carry a member's document off the box", () => {
    const refused = {
      EMBED_ALLOWED_ORIGINS: "https://example.com",
      CODEFOX_EVENT_URL: "https://fennec.example.com/api/webhooks/corsac",
      SUITE_FILE_READERS: "fennec",
      LIBRARY_CORSAC_SECRET: "l".repeat(32),
      LIBRARY_ORIGIN: "https://library.example.com",
    };
    for (const [key, value] of Object.entries(refused))
      expect(() => parseEnv({ ...PLAYGROUND, [key]: value }), key).toThrow(new RegExp(`PLAYGROUND_MODE=on refuses ${key}`));
    // The same keys are untouched elsewhere.
    expect(() => parseEnv({ ...base, EMBED_ALLOWED_ORIGINS: "https://example.com" })).not.toThrow();
  });
});

describe("the public sealed-PDF address", () => {
  it("serves nothing on the playground, before it reads a token or touches the database", async () => {
    on();
    const { GET } = await import("@/app/verify/[vtoken]/artifact/route");
    const res = await GET(new Request("https://playground.test/verify/anything/artifact"), {
      // A promise nobody may await: awaiting it is reading the token.
      params: { then: () => { throw new Error("the token must never be read"); } } as unknown as Promise<{ vtoken: string }>,
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: PUBLIC_ARTIFACT_REFUSAL });
    expect(PUBLIC_ARTIFACT_REFUSAL).toContain("turned off on the playground");
    expect(PUBLIC_ARTIFACT_REFUSAL).toContain("signed in");
  });
});

describe("send to self", () => {
  it("refuses somebody else's address on the playground, and nowhere else", () => {
    off();
    expect(() => assertSendToSelf("ada@example.com", "victim@example.org")).not.toThrow();
    on();
    expect(() => assertSendToSelf("ada@example.com", " ADA@example.com")).not.toThrow();
    expect(() => assertSendToSelf("ada@example.com", "victim@example.org")).toThrow(SEND_TO_SELF_REFUSAL);
    // An ownerless document has nobody it may be sent to.
    expect(() => assertSendToSelf(null, "ada@example.com")).toThrow(PlaygroundRefusalError);
  });

  it("a playground refusal is a service refusal every surface already words, and /api/v1 answers 422", async () => {
    on();
    let caught: unknown;
    try {
      refuseOnPlayground("Webhooks");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(InvalidStateError);
    const res = apiError(caught);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("Webhooks is turned off on the playground.");
  });
});

describe("sign-in doors", () => {
  it("the playground opens Codefox alone: no password, no Google, no Microsoft", () => {
    on();
    expect(signInDoors()).toMatchObject({ codefox: true, google: false, entra: false, password: false });
    fakeEnv.value = { ...fakeEnv.value, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "secret" };
    expect(signInDoors()).toMatchObject({ codefox: true, google: false, entra: false, password: false });
  });

  it("every other install keeps the password door", () => {
    off();
    expect(signInDoors().password).toBe(true);
  });
});

describe("the metered AI client", () => {
  const client: LlmClient = {
    configured: true,
    provider: "fake",
    complete: async () => "{}",
    completeDetailed: async () => ({ text: "{}" }) as never,
  };

  it("names the person to Admin's gateway off the playground, counting nothing", async () => {
    off();
    const complete = vi.fn(async () => "{}");
    await meteredLlmClient({ ...client, complete }, "usr_1", {} as never).complete({ system: "s", user: "u", tier: "fast", maxTokens: 8 });
    expect(complete).toHaveBeenCalledWith({ system: "s", user: "u", tier: "fast", maxTokens: 8, externalUserId: "usr_1" });
  });

  it("on the playground, a call for nobody is refused before it goes out", async () => {
    on();
    const complete = vi.fn(async () => "{}");
    const metered = meteredLlmClient({ ...client, complete }, null, {} as never);
    await expect(metered.complete({ system: "s", user: "u", tier: "fast", maxTokens: 8 })).rejects.toThrow(
      /AI calls on the playground/,
    );
    expect(complete).not.toHaveBeenCalled();
  });
});
