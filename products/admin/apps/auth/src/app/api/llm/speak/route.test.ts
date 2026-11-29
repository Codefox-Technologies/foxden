import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { AI_SPEAK_CONTRACT_VERSION, SPEAK_META_HEADER } from "@codefox/shared/ai/core.ts";
import { DEFAULT_LIMITS } from "@/modules/llm/limits";

const PATH = "/api/llm/speak";
const SECRET = "cape-secret-at-least-32-chars-long!";

const feedSecretFor = vi.fn<(app: string) => string | null>();
const providerCredentials = vi.fn<(id: string) => { apiKey: string; baseUrl: string } | null>();
vi.mock("@/config/env", () => ({
  feedSecretFor: (app: string) => feedSecretFor(app),
  providerCredentials: (id: string) => providerCredentials(id),
  verifyFeedSignature: (app: string, payload: string, header: string | null) => {
    const secret = feedSecretFor(app);
    return secret !== null && verifySignature(payload, secret, header);
  },
}));

vi.mock("@/db/client", () => ({ db: {} }));

const usageEnforcementSnapshot = vi.fn();
vi.mock("@/modules/llm/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/queries")>();
  return { ...actual, usageEnforcementSnapshot: (...args: unknown[]) => usageEnforcementSnapshot(...args) };
});

// The DB read only — `evaluateLimits` stays real, as on /transcribe.
const resolveAppLimits = vi.fn();
vi.mock("@/modules/llm/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/limits")>();
  return { ...actual, resolveAppLimits: (...args: unknown[]) => resolveAppLimits(...args) };
});

const beginUsage = vi.fn();
const finishUsage = vi.fn();
vi.mock("@/modules/llm/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/usage")>();
  return {
    ...actual,
    beginUsage: (...args: unknown[]) => beginUsage(...args),
    finishUsage: (...args: unknown[]) => finishUsage(...args),
  };
});

// The DB read only — the default and the allowlist stay real.
const resolveAudioRouting = vi.fn();
vi.mock("@/modules/llm/audio-routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/audio-routing")>();
  return { ...actual, resolveAudioRouting: (...args: unknown[]) => resolveAudioRouting(...args) };
});

// The real adapter runs; only the network under it is a double.
const vendorFetch = vi.fn<typeof fetch>();

const { POST } = await import("./route");
const { POST: STATUS } = await import("./status/route");

// v2: a voice and no model — Admin's routing for (app, speak) chooses it.
const BODY = { v: AI_SPEAK_CONTRACT_VERSION, voice: "hannah",
  input: "Thank you for calling. Please hold for the next agent.", requestId: "req-s1" };
// v1, still accepted for one release: it names its model.
const BODY_V1 = { ...BODY, v: 1, model: "canopylabs/orpheus-v1-english" };

/** A minimal 16 kHz mono WAV: header plus a few samples. */
function wav(samples = 160): Uint8Array {
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  ascii(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); ascii(8, "WAVE"); ascii(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, "data"); view.setUint32(40, samples * 2, true);
  return out;
}
const AUDIO = wav();

interface BuildOpts { app?: string; body?: unknown; raw?: string; secret?: string; path?: string; timestamp?: string; headers?: Record<string, string> }

function buildRequest(opts: BuildOpts = {}, path = PATH): Request {
  const raw = opts.raw ?? JSON.stringify(opts.body ?? BODY);
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const app = opts.app ?? "cape";
  const signature = signBody(signedGatewayPayload(timestamp, app, opts.path ?? path, raw), opts.secret ?? SECRET);
  return new Request(`https://admin.example.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-codefox-app": app, "x-codefox-timestamp": timestamp, "x-codefox-signature": signature, ...opts.headers },
    body: raw,
  });
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vendorFetch);
  feedSecretFor.mockImplementation((app) => (app === "cape" ? SECRET : null));
  providerCredentials.mockImplementation((id) => (id === "groq" ? { apiKey: "gsk-admin", baseUrl: "https://api.groq.com/openai/v1" } : null));
  usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 0 });
  resolveAppLimits.mockResolvedValue(DEFAULT_LIMITS);
  beginUsage.mockResolvedValue({ id: "llu_s1" });
  finishUsage.mockResolvedValue(undefined);
  vendorFetch.mockImplementation(async () => new Response(AUDIO as unknown as BodyInit, { status: 200, headers: { "content-type": "audio/wav" } }));
  resolveAudioRouting.mockResolvedValue({ model: "canopylabs/orpheus-v1-english" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/llm/speak — authentication (the gateway's gate)", () => {
  it("refuses an unknown app, a wrong secret and a signature minted for another route", async () => {
    expect(await errorOf(await POST(buildRequest({ app: "not-an-app" })))).toBe("unknown_app");
    const wrong = await POST(buildRequest({ secret: "some-other-secret-at-least-32-chars" }));
    expect(wrong.status).toBe(401);
    expect(await errorOf(wrong)).toBe("bad_signature");
    expect(await errorOf(await POST(buildRequest({ path: "/api/llm/transcribe" })))).toBe("bad_signature");
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses a stale timestamp", async () => {
    const res = await POST(buildRequest({ timestamp: String(Math.floor(Date.now() / 1000) - 3600) }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("stale_request");
  });

  it.each(["x-api-key", "authorization"])("refuses a provider-shaped %s header (attack: smuggling a second credential)", async (header) => {
    const res = await POST(buildRequest({ headers: { [header]: "Bearer smuggled" } }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("provider_header_forbidden");
  });
});

describe("POST /api/llm/speak — the request", () => {
  const refusedWith = async (body: unknown, code: string, status = 400) => {
    const res = await POST(buildRequest({ body }));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  };

  it("refuses an unknown contract version", async () => {
    await refusedWith({ ...BODY, v: 3 }, "contract_version_mismatch");
  });

  it("refuses a v2 request that names a model — v2 is routed, never pinned", async () => {
    await refusedWith({ ...BODY, model: "canopylabs/orpheus-v1-english" }, "bad_body");
    expect(resolveAudioRouting).not.toHaveBeenCalled();
  });

  it("refuses input over Groq's 200-character ceiling with its own code, and blank input as a bad body", async () => {
    await refusedWith({ ...BODY, input: "a".repeat(201) }, "input_too_long", 413);
    await refusedWith({ ...BODY, input: "   " }, "bad_body");
  });

  it("accepts exactly 200 characters", async () => {
    const res = await POST(buildRequest({ body: { ...BODY, input: "a".repeat(200) } }));
    expect(res.status).toBe(200);
  });

  it("refuses a v1 model or any voice the gateway does not price (attack: a caller naming its own spend)", async () => {
    await refusedWith({ ...BODY_V1, model: "playai-tts" }, "model_not_allowed");
    await refusedWith({ ...BODY_V1, model: "constructor" }, "model_not_allowed");
    await refusedWith({ ...BODY, voice: "Fritz-PlayAI" }, "voice_not_allowed");
  });

  it("refuses a voice the routed model does not have, and a route a hand edit pointed at a chat model", async () => {
    await refusedWith({ ...BODY, voice: "alloy" }, "voice_not_allowed");
    resolveAudioRouting.mockResolvedValue({ model: "claude-sonnet-5" });
    await refusedWith(BODY, "model_not_allowed");
  });

  it("refuses a missing requestId", async () => {
    const { requestId: _omit, ...rest } = BODY;
    await refusedWith(rest, "bad_body");
  });

  it("refuses an empty user id rather than metering it as somebody", async () => {
    await refusedWith({ ...BODY, externalUserId: "" }, "bad_body");
  });
});

describe("POST /api/llm/speak — limits and configuration", () => {
  it("refuses a disabled app before the meter row", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, enabled: false });
    const res = await POST(buildRequest());
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("app_disabled");
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("refuses at the daily call ceiling", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, dailyCallLimit: 10 });
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 10, monthlySpendMicroUsd: 0 });
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("daily_call_limit_exceeded");
  });

  it("keeps the last 20% of the app's daily calls for its live work: speech_budget_reserved, before the meter row", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, dailyCallLimit: 10 });
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 7, monthlySpendMicroUsd: 0 });
    expect((await POST(buildRequest())).status).toBe(200);
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 8, monthlySpendMicroUsd: 0 });
    beginUsage.mockClear();
    vendorFetch.mockClear();
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("speech_budget_reserved");
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("answers a typed 503 speech_not_configured when Admin holds no GROQ_API_KEY — never a 500", async () => {
    providerCredentials.mockReturnValue(null);
    const res = await POST(buildRequest());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "speech_not_configured" });
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses a replayed requestId as a duplicate", async () => {
    const { DuplicateUsageRequestError } = await import("@/modules/llm/usage");
    beginUsage.mockRejectedValue(new DuplicateUsageRequestError("req-s1"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("duplicate_request");
    expect(vendorFetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/llm/speak — success", () => {
  it("asks Groq for a 16 kHz WAV with Admin's key, meters the characters under tier speak, and answers the audio", async () => {
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);

    const [url, init] = vendorFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/audio/speech");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer gsk-admin");
    expect(JSON.parse(init.body as string)).toEqual({ model: "canopylabs/orpheus-v1-english", input: BODY.input, voice: "hannah",
      response_format: "wav", sample_rate: 16000 });

    expect(beginUsage).toHaveBeenCalledWith({}, { app: "cape", tier: "speak", model: "canopylabs/orpheus-v1-english", externalUserId: null, requestId: "req-s1" });
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_s1" }, "canopylabs/orpheus-v1-english", { status: "succeeded", speechChars: BODY.input.length });

    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(AUDIO))).toBe(true);
    const meta = JSON.parse(res.headers.get(SPEAK_META_HEADER)!);
    expect(meta).toMatchObject({ v: 2, model: "canopylabs/orpheus-v1-english", voice: "hannah", provider: "groq", characters: BODY.input.length });
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "cape", "speak");
  });

  it("speaks with the model a v1 caller names, unrouted, and answers as v1 (one release of overlap)", async () => {
    const res = await POST(buildRequest({ body: BODY_V1 }));
    expect(res.status).toBe(200);
    expect(resolveAudioRouting).not.toHaveBeenCalled();
    expect(JSON.parse((vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as string).model).toBe("canopylabs/orpheus-v1-english");
    expect(JSON.parse(res.headers.get(SPEAK_META_HEADER)!)).toMatchObject({ v: 1, model: "canopylabs/orpheus-v1-english" });
  });

  it("meters the piece for the user Cape names (the admin who voiced the prompt), so the usage row can land on their org", async () => {
    const res = await POST(buildRequest({ body: { ...BODY, externalUserId: "usr_admin_1" } }));
    expect(res.status).toBe(200);
    expect(beginUsage).toHaveBeenCalledWith({}, expect.objectContaining({ app: "cape", tier: "speak", externalUserId: "usr_admin_1" }));
    // Attribution never reaches the vendor.
    const [, init] = vendorFetch.mock.calls[0] as [string, RequestInit];
    expect(init.body as string).not.toContain("usr_admin_1");
  });

  it("logs nothing of the text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await POST(buildRequest({ secret: "wrong-secret-wrong-secret-wrong-secret" }));
    vendorFetch.mockResolvedValueOnce(new Response("echo: Thank you for calling", { status: 500 }));
    await POST(buildRequest());
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain("Thank you for calling");
    expect(logged).toContain("[llm-gateway] refused app=cape code=bad_signature status=401");
    warn.mockRestore();
    error.mockRestore();
  });
});

describe("POST /api/llm/speak — upstream failures", () => {
  it("maps a Groq 429 to 429 with retry-after, and never retries", async () => {
    vendorFetch.mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "7" } }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("upstream_rate_limited");
    expect(res.headers.get("retry-after")).toBe("7");
    expect(vendorFetch).toHaveBeenCalledTimes(1);
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_s1" }, "canopylabs/orpheus-v1-english", { status: "failed", errorCode: "upstream_rate_limited" });
  });

  it.each([[400, 422], [401, 502], [403, 502], [500, 502]])("maps a Groq %i to %i", async (status, mapped) => {
    vendorFetch.mockResolvedValue(new Response("nope", { status }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(mapped);
    expect(await errorOf(res)).toBe(`upstream_${status}`);
  });

  it("maps a 200 that is not a WAV to 502 upstream_malformed, and a timeout to 504", async () => {
    vendorFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x" }), { status: 200 }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream_malformed");
    vendorFetch.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await POST(buildRequest())).status).toBe(504);
  });
});

describe("POST /api/llm/speak/status — is a voice available, without speaking", () => {
  const STATUS_PATH = "/api/llm/speak/status";
  const status = (opts: BuildOpts = {}) => STATUS(buildRequest({ body: { v: 2 }, ...opts }, STATUS_PATH));
  const VOICES = [
    { id: "hannah", label: "Hannah (female)" }, { id: "diana", label: "Diana (female)" }, { id: "autumn", label: "Autumn (female)" },
    { id: "austin", label: "Austin (male)" }, { id: "daniel", label: "Daniel (male)" }, { id: "troy", label: "Troy (male)" },
  ];

  it("says configured, with the routed model and its voices (labelled), and writes no usage row", async () => {
    const res = await status();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ v: 2, configured: true, limit: { allowed: true },
      models: [{ model: "canopylabs/orpheus-v1-english", voices: VOICES.map((v) => v.id) }],
      route: { model: "canopylabs/orpheus-v1-english", configured: true, voices: VOICES } });
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "cape", "speak");
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("answers a v1 caller too, with the same additive shape", async () => {
    const res = await status({ body: { v: 1 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ v: 1, configured: true, models: [{ model: "canopylabs/orpheus-v1-english" }] });
    expect(await errorOf(await status({ body: { v: 3 } }))).toBe("contract_version_mismatch");
  });

  it("says not configured when Admin holds no Groq key, and names the app's refusal when its limits are reached", async () => {
    providerCredentials.mockReturnValue(null);
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, enabled: false });
    expect(await (await status()).json()).toEqual({ v: 2, configured: false, limit: { allowed: false, code: "app_disabled" }, models: [],
      route: { model: "canopylabs/orpheus-v1-english", configured: false, voices: VOICES } });
  });

  it("says speech_budget_reserved once the app has used 80% of today's calls", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, dailyCallLimit: 500 });
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 400, monthlySpendMicroUsd: 0 });
    expect((await (await status()).json()).limit).toEqual({ allowed: false, code: "speech_budget_reserved" });
  });

  it("is signed like every gateway route", async () => {
    const res = await status({ secret: "some-other-secret-at-least-32-chars" });
    expect(res.status).toBe(401);
    const replay = await STATUS(buildRequest({ body: { v: 2 } }, PATH));
    expect(await errorOf(replay)).toBe("bad_signature");
  });
});
