import { beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { AI_STATUS_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import { DEFAULT_LIMITS } from "@/modules/llm/limits";

const PATH = "/api/llm/status";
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

const resolveRouting = vi.fn();
vi.mock("@/modules/llm/policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/policy")>();
  return { ...actual, resolveRouting: (...args: unknown[]) => resolveRouting(...args) };
});

const resolveAudioRouting = vi.fn();
vi.mock("@/modules/llm/audio-routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/audio-routing")>();
  return { ...actual, resolveAudioRouting: (...args: unknown[]) => resolveAudioRouting(...args) };
});

const usageEnforcementSnapshot = vi.fn();
vi.mock("@/modules/llm/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/queries")>();
  return { ...actual, usageEnforcementSnapshot: (...args: unknown[]) => usageEnforcementSnapshot(...args) };
});

// The DB read only — `evaluateLimits` stays real, as on /complete and /transcribe.
const resolveAppLimits = vi.fn();
vi.mock("@/modules/llm/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/limits")>();
  return { ...actual, resolveAppLimits: (...args: unknown[]) => resolveAppLimits(...args) };
});

const beginUsage = vi.fn();
vi.mock("@/modules/llm/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/usage")>();
  return { ...actual, beginUsage: (...args: unknown[]) => beginUsage(...args) };
});

const { POST } = await import("./route");

function buildRequest(opts: { app?: string; body?: unknown; secret?: string; path?: string } = {}): Request {
  const raw = JSON.stringify(opts.body ?? { v: AI_STATUS_CONTRACT_VERSION });
  const app = opts.app ?? "cape";
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return new Request(`https://admin.example.com${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-codefox-app": app,
      "x-codefox-timestamp": timestamp,
      "x-codefox-signature": signBody(signedGatewayPayload(timestamp, app, opts.path ?? PATH, raw), opts.secret ?? SECRET),
    },
    body: raw,
  });
}

const MODELS: Record<string, string> = { fast: "claude-haiku-4-5", best: "claude-opus-5-5", realtime: "claude-haiku-4-5" };

beforeEach(() => {
  vi.clearAllMocks();
  feedSecretFor.mockImplementation((app) => (app === "cape" ? SECRET : null));
  providerCredentials.mockImplementation((id) =>
    id === "anthropic" ? { apiKey: "sk-admin", baseUrl: "https://api.anthropic.com" } : id === "groq" ? { apiKey: "gsk", baseUrl: "https://api.groq.com/openai/v1" } : null,
  );
  resolveRouting.mockImplementation(async (_db, _app, tier: string) => ({ model: MODELS[tier], maxOutputTokens: 4096 }));
  resolveAudioRouting.mockImplementation(async (_db, _app, tier: string) =>
    ({ model: tier === "transcribe" ? "whisper-large-v3-turbo" : "canopylabs/orpheus-v1-english" }));
  usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 37, monthlySpendMicroUsd: 1_250_000 });
  resolveAppLimits.mockResolvedValue(DEFAULT_LIMITS);
});

describe("POST /api/llm/status", () => {
  it("tells the app its routing, its limits and which keys this deployment holds — with no usage row", async () => {
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      v: AI_STATUS_CONTRACT_VERSION,
      limit: { allowed: true },
      limits: { enabled: true, dailyCallLimit: 500, dailyCalls: 37, monthlySpendLimitUsd: 100, monthlySpendUsd: 1.25, configured: false },
      tiers: [
        { tier: "fast", model: "claude-haiku-4-5", configured: true },
        { tier: "best", model: "claude-opus-5-5", configured: true },
        { tier: "realtime", model: "claude-haiku-4-5", configured: true },
      ],
      transcription: [{ model: "whisper-large-v3-turbo", configured: true }],
      transcribe: { model: "whisper-large-v3-turbo", configured: true },
      speak: { model: "canopylabs/orpheus-v1-english", configured: true },
    });
    expect(resolveRouting).toHaveBeenCalledWith({}, "cape", "best");
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "cape", "transcribe");
    expect(resolveAudioRouting).toHaveBeenCalledWith({}, "cape", "speak");
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("says when this deployment has no key for a tier's vendor, or no Groq key for transcription", async () => {
    providerCredentials.mockReturnValue(null);
    const body = await (await POST(buildRequest())).json();
    expect(body.tiers.every((t: { configured: boolean }) => !t.configured)).toBe(true);
    expect(body.transcription).toEqual([{ model: "whisper-large-v3-turbo", configured: false }]);
    expect([body.transcribe, body.speak]).toEqual([
      { model: "whisper-large-v3-turbo", configured: false },
      { model: "canopylabs/orpheus-v1-english", configured: false },
    ]);
  });

  it("names the refusal /complete and /transcribe would give: the app switched off, or a ceiling reached", async () => {
    resolveAppLimits.mockResolvedValueOnce({ ...DEFAULT_LIMITS, enabled: false, configured: true });
    expect((await (await POST(buildRequest())).json()).limit).toEqual({ allowed: false, code: "app_disabled" });
    usageEnforcementSnapshot.mockResolvedValueOnce({ dailyCalls: 500, monthlySpendMicroUsd: 0 });
    expect((await (await POST(buildRequest())).json()).limit).toEqual({ allowed: false, code: "daily_call_limit_exceeded" });
  });

  it("is signed like every gateway route: a wrong secret or another route's signature learns nothing", async () => {
    const wrong = await POST(buildRequest({ secret: "wrong-secret-wrong-secret-wrong-secret" }));
    expect(wrong.status).toBe(401);
    const replayed = await POST(buildRequest({ path: "/api/llm/complete" }));
    expect(replayed.status).toBe(401);
    expect(resolveRouting).not.toHaveBeenCalled();
  });

  it("refuses a version it does not speak", async () => {
    const res = await POST(buildRequest({ body: { v: 99 } }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("contract_version_mismatch");
  });
});
