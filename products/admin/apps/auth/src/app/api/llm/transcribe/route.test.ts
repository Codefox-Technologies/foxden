import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { AI_TRANSCRIBE_CONTRACT_VERSION, TRANSCRIBE_META_HEADER, transcribeSignedBody } from "@codefox/shared/ai/core.ts";
import { DEFAULT_LIMITS } from "@/modules/llm/limits";

const PATH = "/api/llm/transcribe";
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

// The DB read only — `evaluateLimits` stays real, as on /complete and /classify.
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

const AUDIO = Buffer.from("RIFF....WAVEfmt the caller's card number is four two four two");
// v2: no model — Admin's routing for (app, transcribe) chooses it.
const META = { v: AI_TRANSCRIBE_CONTRACT_VERSION, language: "en", temperature: 0, requestId: "req-t1" };
// v1, still accepted for one release: it names its model.
const META_V1 = { v: 1, model: "whisper-large-v3-turbo", language: "en", temperature: 0, requestId: "req-t1" };

const VENDOR_OK = {
  task: "transcribe",
  language: "english",
  duration: 61.5,
  text: " Hello, this is Cape.",
  segments: [
    { id: 0, seek: 0, start: 0.5, end: 2.25, text: " Hello, this is Cape.", tokens: [1, 2], avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1 },
    { id: 1, start: "bad", end: 3, text: "dropped" },
  ],
};

interface BuildOpts {
  app?: string | null;
  meta?: unknown;
  metaRaw?: string | null;
  audio?: Buffer;
  secret?: string;
  path?: string;
  timestamp?: string;
  signature?: string;
  headers?: Record<string, string>;
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function buildRequest(opts: BuildOpts = {}): Request {
  const metaRaw = opts.metaRaw === undefined ? JSON.stringify(opts.meta ?? META) : opts.metaRaw;
  const audio = opts.audio ?? AUDIO;
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const app = opts.app === undefined ? "cape" : opts.app;
  const signature =
    opts.signature ??
    signBody(signedGatewayPayload(timestamp, app ?? "cape", opts.path ?? PATH, transcribeSignedBody(metaRaw ?? "", sha(audio))), opts.secret ?? SECRET);
  return new Request(`https://admin.example.com${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "audio/wav",
      ...(app === null ? {} : { "x-codefox-app": app }),
      ...(metaRaw === null ? {} : { [TRANSCRIBE_META_HEADER]: metaRaw }),
      "x-codefox-timestamp": timestamp,
      "x-codefox-signature": signature,
      ...opts.headers,
    },
    body: new Uint8Array(audio),
  });
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vendorFetch);
  feedSecretFor.mockImplementation((app) => (app === "cape" || app === "fennec" ? SECRET : null));
  providerCredentials.mockImplementation((id) => (id === "groq" ? { apiKey: "gsk-admin", baseUrl: "https://api.groq.com/openai/v1" } : null));
  usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 0 });
  resolveAppLimits.mockResolvedValue(DEFAULT_LIMITS);
  beginUsage.mockResolvedValue({ id: "llu_t1" });
  finishUsage.mockResolvedValue(undefined);
  vendorFetch.mockImplementation(async () => new Response(JSON.stringify(VENDOR_OK), { status: 200 }));
  resolveAudioRouting.mockResolvedValue({ model: "whisper-large-v3-turbo" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/llm/transcribe — authentication (the gateway's gate)", () => {
  it("refuses an unknown app and an app with no feed secret", async () => {
    expect(await errorOf(await POST(buildRequest({ app: "not-an-app" })))).toBe("unknown_app");
    const res = await POST(buildRequest({ app: "management" }));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("no_feed_secret");
  });

  it("refuses a missing or stale timestamp", async () => {
    expect(await errorOf(await POST(buildRequest({ timestamp: "abc" })))).toBe("bad_timestamp");
    const stale = await POST(buildRequest({ timestamp: String(Math.floor(Date.now() / 1000) - 3600) }));
    expect(stale.status).toBe(401);
    expect(await errorOf(stale)).toBe("stale_request");
  });

  it("refuses a wrong secret", async () => {
    const res = await POST(buildRequest({ secret: "some-other-secret-at-least-32-chars" }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it("refuses a signature minted for /api/llm/complete (attack: cross-route replay)", async () => {
    const res = await POST(buildRequest({ path: "/api/llm/complete" }));
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it("refuses different audio under a captured signature (attack: body swap)", async () => {
    const ts = Math.floor(Date.now() / 1000).toString();
    const signature = signBody(signedGatewayPayload(ts, "cape", PATH, transcribeSignedBody(JSON.stringify(META), sha(AUDIO))), SECRET);
    const res = await POST(buildRequest({ audio: Buffer.from("RIFF....other audio entirely"), timestamp: ts, signature }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("bad_signature");
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses changed metadata under a captured signature (attack: billing a different model or request id)", async () => {
    const ts = Math.floor(Date.now() / 1000).toString();
    const signature = signBody(signedGatewayPayload(ts, "cape", PATH, transcribeSignedBody(JSON.stringify(META), sha(AUDIO))), SECRET);
    const res = await POST(buildRequest({ meta: { ...META, requestId: "req-other" }, timestamp: ts, signature }));
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it.each(["x-api-key", "authorization"])("refuses a provider-shaped %s header (attack: smuggling a second credential)", async (header) => {
    const res = await POST(buildRequest({ headers: { [header]: "Bearer smuggled" } }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("provider_header_forbidden");
  });

  it("refuses a declared body over its own cap before reading it or checking the caller", async () => {
    const res = await POST(buildRequest({ headers: { "content-length": "30000000" } }));
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toBe("payload_too_large");
    expect(feedSecretFor).not.toHaveBeenCalled();
  });

  it("refuses a body that streams past the cap with no length declared", async () => {
    const big = Buffer.alloc(25_000_001, 1);
    const res = await POST(buildRequest({ audio: big }));
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toBe("payload_too_large");
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("accepts a body over the JSON routes' 1 MB cap (a 20-minute piece is ~19 MB)", async () => {
    const res = await POST(buildRequest({ audio: Buffer.alloc(19_200_044, 1) }));
    expect(res.status).toBe(200);
  });

  it("refuses a missing metadata header", async () => {
    const res = await POST(buildRequest({ metaRaw: null }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("bad_body");
  });
});

describe("POST /api/llm/transcribe — metadata", () => {
  const refusedWith = async (meta: unknown, code: string, status = 400) => {
    const res = await POST(buildRequest({ meta }));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  };

  it("refuses an unknown contract version", async () => {
    await refusedWith({ ...META, v: 3 }, "contract_version_mismatch");
    await refusedWith({ ...META, v: 0 }, "contract_version_mismatch");
  });

  it("refuses a v2 request that names a model (attack: a caller choosing its own spend) — v2 is routed, never pinned", async () => {
    await refusedWith({ ...META, model: "whisper-large-v3-turbo" }, "bad_body");
    expect(resolveAudioRouting).not.toHaveBeenCalled();
  });

  it("refuses non-JSON metadata", async () => {
    const res = await POST(buildRequest({ metaRaw: "not json" }));
    expect(await errorOf(res)).toBe("bad_body");
  });

  it("refuses a v1 model the gateway does not price (attack: a caller naming its own spend)", async () => {
    await refusedWith({ ...META_V1, model: "whisper-large-v3" }, "model_not_allowed");
    await refusedWith({ ...META_V1, model: "claude-opus-5-5" }, "model_not_allowed");
  });

  it("refuses a vocabulary that is not a list of strings", async () => {
    await refusedWith({ ...META, vocabulary: "Codefox, Cape" }, "bad_body");
    await refusedWith({ ...META, vocabulary: [1, 2] }, "bad_body");
  });

  it("refuses a malformed language or a missing requestId", async () => {
    await refusedWith({ ...META, language: "en; drop table" }, "bad_body");
    const { requestId: _omit, ...rest } = META;
    await refusedWith(rest, "bad_body");
  });
});

describe("POST /api/llm/transcribe — limits and configuration", () => {
  it("refuses a disabled app before the meter row", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, enabled: false });
    const res = await POST(buildRequest());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "app_disabled" });
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("refuses at the 30-day spend ceiling", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, monthlySpendLimitMicroUsd: 1_000 });
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 1_000 });
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("monthly_spend_limit_exceeded");
  });

  it("answers 503 provider_not_configured when Admin holds no GROQ_API_KEY", async () => {
    providerCredentials.mockReturnValue(null);
    const res = await POST(buildRequest());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "provider_not_configured" });
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses a replayed requestId as a duplicate", async () => {
    const { DuplicateUsageRequestError } = await import("@/modules/llm/usage");
    beginUsage.mockRejectedValue(new DuplicateUsageRequestError("req-t1"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("duplicate_request");
    expect(vendorFetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/llm/transcribe — success", () => {
  it("sends Groq the audio with Admin's key and verbose segments, meters the audio under tier transcribe, and returns the contract", async () => {
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);

    const [url, init] = vendorFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer gsk-admin");
    const form = init.body as FormData;
    expect([form.get("model"), form.get("response_format"), form.getAll("timestamp_granularities[]"), form.get("language"), form.get("temperature")])
      .toEqual(["whisper-large-v3-turbo", "verbose_json", ["segment"], "en", "0"]);
    expect(Buffer.from(await (form.get("file") as Blob).arrayBuffer()).equals(AUDIO)).toBe(true);
    expect(vendorFetch).toHaveBeenCalledTimes(1);

    expect(beginUsage).toHaveBeenCalledWith({}, { app: "cape", tier: "transcribe", model: "whisper-large-v3-turbo", externalUserId: null, requestId: "req-t1" });
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_t1" }, "whisper-large-v3-turbo", { status: "succeeded", audioMs: 61_500 });

    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["duration", "language", "latencyMs", "model", "provider", "segments", "v"]);
    expect(body).toMatchObject({ v: 2, model: "whisper-large-v3-turbo", provider: "groq", language: "english", duration: 61.5 });
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "cape", "transcribe");
    expect(body.segments).toEqual([{ start: 0.5, end: 2.25, text: " Hello, this is Cape.", avg_logprob: -0.2, no_speech_prob: 0.01 }]);
  });

  it("asks the model Admin routes the calling app's transcribe tier to, and says so in the answer and the meter", async () => {
    const res = await POST(buildRequest({ app: "fennec" }));
    expect(res.status).toBe(200);
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "fennec", "transcribe");
    expect(beginUsage).toHaveBeenCalledWith({}, expect.objectContaining({ app: "fennec", tier: "transcribe", model: "whisper-large-v3-turbo" }));
    expect((await res.json()).model).toBe("whisper-large-v3-turbo");
  });

  it("refuses when a hand-edited route names nothing it can price, before the meter row", async () => {
    resolveAudioRouting.mockResolvedValue({ model: "claude-sonnet-5" });
    const res = await POST(buildRequest());
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("model_not_allowed");
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("passes the vocabulary hint to Whisper as its prompt, capped, and never sends a blank one", async () => {
    const long = "x".repeat(41);
    const terms = ["Codefox", " Cape  AI ", "codefox", long, ...Array.from({ length: 60 }, (_, i) => `Client ${i}`)];
    const res = await POST(buildRequest({ meta: { ...META, vocabulary: terms } }));
    expect(res.status).toBe(200);
    const form = (vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    const prompt = String(form.get("prompt"));
    expect(prompt.startsWith("Codefox, Cape AI, Client 0, Client 1")).toBe(true);
    expect(prompt).not.toContain(long);
    expect(prompt.split(", ").length).toBeLessThanOrEqual(40);
    expect(prompt.length).toBeLessThanOrEqual(400);

    vendorFetch.mockClear();
    await POST(buildRequest({ meta: { ...META, vocabulary: ["  ", ""] } }));
    await POST(buildRequest({ meta: { ...META, requestId: "req-t2" } }));
    expect(vendorFetch).toHaveBeenCalledTimes(2);
    for (const [, init] of vendorFetch.mock.calls as [string, RequestInit][]) {
      expect((init.body as FormData).has("prompt")).toBe(false);
    }
  });

  it("names the file for its content type, so a call recording in MP3 is not sent as a WAV", async () => {
    await POST(buildRequest({ headers: { "content-type": "audio/mpeg" } }));
    const file = ((vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData).get("file") as File;
    expect([file.name, file.type]).toEqual(["audio.mp3", "audio/mpeg"]);
    vendorFetch.mockClear();
    await POST(buildRequest({ headers: { "content-type": "application/octet-stream" } }));
    const fallback = ((vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData).get("file") as File;
    expect([fallback.name, fallback.type]).toEqual(["audio.wav", "audio/wav"]);
  });

  it("meters the piece for the user Cape names (the call's agent), so the usage row can land on their org", async () => {
    const res = await POST(buildRequest({ meta: { ...META, externalUserId: "usr_agent_1" } }));
    expect(res.status).toBe(200);
    expect(beginUsage).toHaveBeenCalledWith({}, expect.objectContaining({ app: "cape", tier: "transcribe", externalUserId: "usr_agent_1" }));
    // Attribution never reaches the vendor.
    const form = (vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    expect([...form.keys()]).not.toContain("externalUserId");
  });

  it("logs nothing of the audio or the transcript", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await POST(buildRequest({ secret: "wrong-secret-wrong-secret-wrong-secret" }));
    await POST(buildRequest());
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain("card number");
    expect(logged).not.toContain("Hello, this is Cape");
    expect(logged).toContain("[llm-gateway] refused app=cape code=bad_signature status=401");
    warn.mockRestore();
    error.mockRestore();
  });
});

describe("POST /api/llm/transcribe — upstream failures (statuses Cape's retry rule reads)", () => {
  it("maps a Groq 429 to 429 with retry-after, and never retries", async () => {
    vendorFetch.mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "7" } }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("upstream_rate_limited");
    expect(res.headers.get("retry-after")).toBe("7");
    expect(vendorFetch).toHaveBeenCalledTimes(1);
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_t1" }, "whisper-large-v3-turbo", { status: "failed", errorCode: "upstream_rate_limited" });
  });

  it.each([[400, 422], [413, 422], [401, 502], [403, 502], [500, 502], [503, 502]])(
    "maps a Groq %i to %i (the audio refused is terminal; our key or their outage is retryable)",
    async (status, mapped) => {
      vendorFetch.mockResolvedValue(new Response("echo: the caller's card number", { status }));
      const res = await POST(buildRequest());
      expect(res.status).toBe(mapped);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: `upstream_${status}` });
      expect(text).not.toContain("card number");
    },
  );

  it("maps a timeout to 504 and a dropped connection to 502", async () => {
    vendorFetch.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await POST(buildRequest())).status).toBe(504);
    vendorFetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream_unreachable");
  });

  it("maps a 200 without segments to 502 upstream_malformed", async () => {
    vendorFetch.mockResolvedValue(new Response(JSON.stringify({ text: "plain json" }), { status: 200 }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream_malformed");
  });
});

describe("POST /api/llm/transcribe — the v1 shape, still accepted for one release", () => {
  it("transcribes with the model a v1 caller names, unrouted, and answers as v1", async () => {
    const res = await POST(buildRequest({ meta: META_V1 }));
    expect(res.status).toBe(200);
    expect(resolveAudioRouting).not.toHaveBeenCalled();
    const form = (vendorFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3-turbo");
    expect(form.has("prompt")).toBe(false);
    expect(beginUsage).toHaveBeenCalledWith({}, expect.objectContaining({ tier: "transcribe", model: "whisper-large-v3-turbo" }));
    expect(await res.json()).toMatchObject({ v: 1, model: "whisper-large-v3-turbo" });
  });
});
