import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeSignedBody } from "@codefox/shared/ai/core.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";

/**
 * Call transcription through Codefox Admin (the only route since).
 * A call's audio goes to Admin's `transcribe` tier, on the signed
 * gateway credential Fennec uses for chat, naming no model, and never to a
 * vendor on a key of Fennec's own. Without Admin, calls are not transcribed.
 * Whether calls are transcribed at all stays Fennec's switch,
 * CALL_TRANSCRIPTION=true.
 */

const BASE = {
  DATABASE_URL: "postgres://crm:pw@db:5432/codefox_crm",
  APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
};
const ADMIN = { CODEFOX_AUTH_ORIGIN: "https://admin.acme.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) };
/** Fennec's retired speech-to-text keys, as an old .env may still hold them. Read by nothing. */
const KEY = {
  AI_TRANSCRIBE_API_KEY: "gsk-fennec-own",
  AI_TRANSCRIBE_API_URL: "https://api.groq.com/openai/v1/audio/transcriptions",
  AI_TRANSCRIBE_MODEL: "whisper-large-v3-turbo",
};
/** What production Fennec's .env held, under the oldest names: the estate's self-hosted Whisper. Read by nothing. */
const OLD = {
  CALL_STT_API_KEY: "dummy-self-hosted",
  CALL_STT_API_URL: "http://codefox-recall-stt-1:9000/v1/audio/transcriptions",
  CALL_STT_MODEL: "small.en",
};
/** The retired one-key-for-chat-and-speech lines: a made-up string of the right shape. Read by nothing. */
const SHARED = {
  AI_API_KEY: "sk-proj-fennec-fixture-not-a-key",
  AI_MODEL_FAST: "fast-model",
  AI_MODEL_BEST: "best-model",
  AI_TRANSCRIBE_MODEL: "whisper-1",
};
const AI_VARS = ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET", "CALL_TRANSCRIPTION", "CODEFOX_APEX", "ANTHROPIC_API_KEY",
  "AI_API_KEY", "AI_PROVIDER", "AI_BASE_URL", "AI_MODEL_FAST", "AI_MODEL_BEST", ...Object.keys(KEY), ...Object.keys(OLD)];
const saidAll = () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  return () => [...warn.mock.calls, ...info.mock.calls].map((c) => String(c[0])).join("\n");
};
const saved = { ...process.env };

async function load(vars: Record<string, string>) {
  process.env = { ...saved, ...BASE, ...vars };
  for (const k of AI_VARS) {
    if (!(k in vars)) delete process.env[k];
  }
  const env = await import("@/config/env");
  const transcription = await import("./transcription");
  return { env: env.env, features: env.features, ...transcription };
}

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("where a call is transcribed", () => {
  it.each([
    ["Admin connected, switched on", { ...ADMIN, CALL_TRANSCRIPTION: "true" }, "gateway"],
    ["Admin connected, a retired key left, switched on", { ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "true" }, "gateway"],
    ["Admin connected, switch unset: off, no box starts sending audio by upgrading", { ...ADMIN }, null],
    ["Admin connected, a retired key left, switch unset: the key no longer switches it on", { ...ADMIN, ...KEY }, null],
    ["no Admin, a retired key set, switched on: off, the key is never used", { ...KEY, CALL_TRANSCRIPTION: "true" }, null],
    ["no Admin, the old self-hosted Whisper lines, switched on: off", { ...OLD, CALL_TRANSCRIPTION: "true" }, null],
    ["no Admin, the retired shared key, switched on: off", { ...SHARED, CALL_TRANSCRIPTION: "true" }, null],
    ["no Admin, switched on: off, and the row says what to set", { CALL_TRANSCRIPTION: "true" }, null],
    ["switched off, whatever is configured", { ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "false" }, null],
  ] as const)("%s", async (_name, vars, route) => {
    saidAll();
    const m = await load(vars);
    expect(m.features.callTranscriptionRoute()).toBe(route);
    expect(m.features.callTranscription()).toBe(route !== null);
    expect(m.sttConfigFromEnv()?.kind ?? null).toBe(route);
  });

  it("names no model and holds no vendor key on the gateway route", async () => {
    saidAll();
    const m = await load({ ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "true" });
    const config = m.sttConfigFromEnv();
    expect(config).toEqual({ kind: "gateway", origin: ADMIN.CODEFOX_AUTH_ORIGIN, secret: ADMIN.CODEFOX_AUTH_FEED_SECRET, audioBasicAuth: undefined });
    expect(JSON.stringify(config)).not.toMatch(/whisper|gsk-fennec-own|groq/);
  });
});

/**
 * The retired speech-to-text keys: AI_TRANSCRIBE_*, the older
 * CALL_STT_* and the chat key that used to serve speech are read by nothing.
 * Left in a .env they are named at boot, never refuse a boot, and never carry
 * a call's audio anywhere but Admin.
 */
describe("Fennec's retired speech-to-text keys", () => {
  it("connected: the gateway only, every leftover named by name and never by value, nothing sent to the old endpoint", async () => {
    const said = saidAll();
    const m = await load({ ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "true" });
    expect(() => m.env()).not.toThrow();
    expect(m.features.callTranscriptionRoute()).toBe("gateway");
    expect(said()).toContain("AI_TRANSCRIBE_API_KEY, AI_TRANSCRIBE_API_URL, AI_TRANSCRIBE_MODEL are no longer read");
    expect(said()).not.toContain("gsk-fennec-own");
    const { sent, fetchImpl } = gatewayFake(() => ok("whisper-large-v3-turbo"));
    await m.transcribeAudioUrl("https://8.8.8.8/rec.mp3", m.sttConfigFromEnv()!, { fetchImpl });
    expect(sent.filter((s) => s.method === "POST").map((s) => s.url)).toEqual(["https://admin.acme.test/api/llm/transcribe"]);
  });

  it("connected through the apex alone: the gateway", async () => {
    saidAll();
    const m = await load({ CODEFOX_APEX: "acme.test", CODEFOX_AUTH_FEED_SECRET: ADMIN.CODEFOX_AUTH_FEED_SECRET, CALL_TRANSCRIPTION: "true" });
    expect(m.features.callTranscriptionRoute()).toBe("gateway");
    expect(m.sttConfigFromEnv()).toMatchObject({ kind: "gateway", origin: "https://admin.acme.test" });
  });

  it("a leftover vendor key never routes around Admin's gateway: half sets, broken URLs and whole sets all boot, and none transcribes", async () => {
    const leftovers: Record<string, string>[] = [{ AI_TRANSCRIBE_API_KEY: "gsk" }, { ...KEY, AI_TRANSCRIBE_API_URL: "api.groq.com/openai" }, { ...KEY }, { ...OLD }, { ...SHARED }];
    for (const vars of leftovers) {
      vi.resetModules();
      const said = saidAll();
      const m = await load({ ...vars, CALL_TRANSCRIPTION: "true" });
      expect(() => m.env()).not.toThrow();
      expect(m.features.callTranscriptionRoute()).toBeNull();
      expect(m.sttConfigFromEnv()).toBeNull();
      expect(said()).toMatch(/is retired \(dead\)|no longer read/);
      vi.restoreAllMocks();
    }
  });

  it("connected with the switch unset and the old lines left: off, and boot says CALL_TRANSCRIPTION=true is what turns it on", async () => {
    const said = saidAll();
    const m = await load({ ...ADMIN, ...OLD });
    expect(() => m.env()).not.toThrow();
    expect(m.features.callTranscriptionRoute()).toBeNull();
    expect(said()).toContain("the old speech-to-text key no longer turns it on). Set CALL_TRANSCRIPTION=true");
    expect(said()).not.toContain("dummy-self-hosted");
  });

  it("neither: off, no route and no error", async () => {
    saidAll();
    const m = await load({});
    expect(() => m.env()).not.toThrow();
    expect(m.features.callTranscriptionRoute()).toBeNull();
    expect(m.sttConfigFromEnv()).toBeNull();
  });
});

/** Minimal Response stand-in, as `transcription.test.ts` uses. */
function res(body: unknown, opts: { status?: number; contentType?: string } = {}): Response {
  const str = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(str);
  return {
    status: opts.status ?? 200, type: "basic", ok: (opts.status ?? 200) < 400,
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? opts.contentType ?? "application/json"
      : h.toLowerCase() === "content-length" ? String(bytes.byteLength) : null) },
    async text() { return str; },
    async arrayBuffer() { return bytes.buffer; },
  } as unknown as Response;
}

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };
function gatewayFake(answer: () => Response) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    sent.push({ url: String(url), method, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
    return method === "GET" ? res("FAKE_MP3_BYTES", { contentType: "audio/mpeg" }) : answer();
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}
const ok = (model: string) => res({ v: 2, model, provider: "groq", language: "english", duration: 12, latencyMs: 40,
  segments: [{ start: 0, end: 2, text: " Hello, this is Fennec." }, { start: 2, end: 4, text: "  Calling about   the deal. " }] });

describe("through Codefox Admin's transcribe tier", () => {
  it("posts the recording to /api/llm/transcribe as app fennec, signed, naming no model — and nothing to the vendor", async () => {
    saidAll();
    const m = await load({ ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "true" });
    const { sent, fetchImpl } = gatewayFake(() => ok("whisper-large-v3-turbo"));
    const r = await m.transcribeAudioUrl("https://8.8.8.8/rec.mp3", m.sttConfigFromEnv()!, { fetchImpl });
    expect(r).toEqual({ status: "ok", text: "Hello, this is Fennec. Calling about the deal.", model: "whisper-large-v3-turbo" });
    expect(sent.map((s) => [s.method, s.url])).toEqual([["GET", "https://8.8.8.8/rec.mp3"], ["POST", "https://admin.acme.test/api/llm/transcribe"]]);
    // No direct vendor path: no Groq URL, no bearer key, ever.
    expect(sent.some((s) => /groq|openai/.test(s.url))).toBe(false);
    const post = sent[1]!;
    expect(post.headers.authorization).toBeUndefined();
    expect(post.headers["x-codefox-app"]).toBe("fennec");
    expect(post.headers["content-type"]).toBe("audio/mpeg"); // Admin names the vendor's file by it
    const metaRaw = post.headers["x-codefox-transcribe"]!;
    const meta = JSON.parse(metaRaw);
    expect(meta).toMatchObject({ v: 2 });
    expect(meta).not.toHaveProperty("model");
    const audio = Buffer.from(post.body as ArrayBuffer);
    expect(audio.toString()).toBe("FAKE_MP3_BYTES");
    const digest = createHash("sha256").update(audio).digest("hex");
    expect(post.headers["x-codefox-signature"]).toBe(signBody(
      signedGatewayPayload(post.headers["x-codefox-timestamp"]!, "fennec", "/api/llm/transcribe", transcribeSignedBody(metaRaw, digest)),
      ADMIN.CODEFOX_AUTH_FEED_SECRET,
    ));
  });

  it("keeps whatever model Admin says heard it", async () => {
    const m = await load({ ...ADMIN });
    const { fetchImpl } = gatewayFake(() => ok("acme/ears-3"));
    const r = await m.transcribeAudioUrl("https://8.8.8.8/rec.wav", { kind: "gateway", origin: ADMIN.CODEFOX_AUTH_ORIGIN, secret: "s" }, { fetchImpl });
    expect(r).toMatchObject({ status: "ok", model: "acme/ears-3" });
  });

  it("names the call's owner in the metadata when there is one, and nothing about them otherwise", async () => {
    const m = await load({ ...ADMIN });
    const config = { kind: "gateway", origin: ADMIN.CODEFOX_AUTH_ORIGIN, secret: "s" } as const;
    const owned = gatewayFake(() => ok("acme/ears-3"));
    await m.transcribeAudioUrl("https://8.8.8.8/rec.wav", config, { fetchImpl: owned.fetchImpl, externalUserId: "usr_rep" });
    expect(JSON.parse(owned.sent[1]!.headers["x-codefox-transcribe"]!)).toMatchObject({ externalUserId: "usr_rep" });
    const nobody = gatewayFake(() => ok("acme/ears-3"));
    await m.transcribeAudioUrl("https://8.8.8.8/rec.wav", config, { fetchImpl: nobody.fetchImpl });
    expect(JSON.parse(nobody.sent[1]!.headers["x-codefox-transcribe"]!)).not.toHaveProperty("externalUserId");
  });

  it.each([
    [429, "daily_call_limit_exceeded", "retry"],
    [429, "upstream_rate_limited", "retry"],
    [502, "upstream_500", "retry"],
    [504, "upstream_timeout", "retry"],
    [409, "duplicate_request", "retry"],
    [400, "contract_version_mismatch", "retry"], // an Admin older than Fennec: deploy it, and the retries land
    [503, "provider_not_configured", "skip"],
    [503, "provider_not_configured:groq", "skip"],
    [400, "model_not_allowed", "skip"],
    [403, "app_disabled", "skip"],
    [401, "bad_signature", "skip"],
    [422, "upstream_400", "skip"],
  ] as const)("reads a gateway %i %s as %s, with no fallback to a leftover key", async (status, error, outcome) => {
    saidAll();
    const m = await load({ ...ADMIN, ...KEY, CALL_TRANSCRIPTION: "true" });
    const { sent, fetchImpl } = gatewayFake(() => res({ error }, { status }));
    const r = await m.transcribeAudioUrl("https://8.8.8.8/rec.wav", m.sttConfigFromEnv()!, { fetchImpl });
    expect(r.status).toBe(outcome);
    expect(r).toHaveProperty("reason", expect.stringContaining(`Foxden Admin ${status}:${error}`));
    expect(sent.filter((s) => s.method === "POST")).toHaveLength(1);
  });

  it("refuses audio over Admin's own cap before sending it", async () => {
    const m = await load({ ...ADMIN });
    const big = { ...res("x", { contentType: "audio/wav" }), headers: { get: (h: string) => (h === "content-type" ? "audio/wav" : h === "content-length" ? "25000001" : null) } };
    const fetchImpl = (async () => big) as unknown as typeof fetch;
    const r = await m.transcribeAudioUrl("https://8.8.8.8/rec.wav", { kind: "gateway", origin: ADMIN.CODEFOX_AUTH_ORIGIN, secret: "s" }, { fetchImpl });
    expect(r).toMatchObject({ status: "skip", reason: expect.stringContaining("too large") });
  });
});

describe("the integrations row says what turns it on", () => {
  it("names the switch and the gateway, and never a retired key", async () => {
    saidAll();
    await load({ ...ADMIN });
    const rows = new Map((await import("@/modules/settings/integrations")).listIntegrations().map((row) => [row.id, row]));
    expect(rows.get("call_transcription")).toMatchObject({ configured: false,
      variables: ["CALL_TRANSCRIPTION=true", "CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"],
      enables: expect.stringMatching(/through Foxden Admin's AI gateway, which chooses the model/) });
    vi.resetModules();
    await load({ ...KEY, CALL_TRANSCRIPTION: "true" });
    const off = new Map((await import("@/modules/settings/integrations")).listIntegrations().map((row) => [row.id, row]));
    expect(off.get("call_transcription")).toMatchObject({
      configured: false,
      variables: ["CALL_TRANSCRIPTION=true", "CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"],
    });
    expect(JSON.stringify(off.get("call_transcription"))).not.toMatch(/AI_TRANSCRIBE/);
  });
});
