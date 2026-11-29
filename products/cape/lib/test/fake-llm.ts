import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AdminGatewayStatus } from "@codefox/shared/ai/core.ts";

/**
 * A loopback fake of Anthropic's Messages API (plan 05 A2), like `./fake-stt.ts` is of the speech vendors: `POST
 * /v1/messages` answered in the API's own shape (a `thinking` block before the text, as Opus 5.5 sends with adaptive
 * thinking on), and `GET /v1/models` for the engine's model check. Every request is recorded — headers and the JSON
 * body — so a test can show exactly what would have left the box. There is no Anthropic key on the box: until there
 * is, this is the only "model" Cape has ever spoken to.
 *
 * By default it answers with the first outcome of whatever enum the request's schema offers (so a test sees the call's
 * own set), two summary lines and confidence 0.82. `reply` scripts the answer (an object is sent as JSON text, a string
 * as is); `mode` scripts failures: `overloaded` (529), `down` (503), `refuse` (400), `refusal` (200 with
 * `stop_reason: "refusal"`), `slow` (answers after `slowMs`, `during` runs while it is held). `model` is what it says
 * answered (a substitute model is a test case); `stopReason` is the answer's `stop_reason` (`max_tokens` is a cut-off answer).
 *
 * It is also the Codefox Admin AI gateway (`POST /api/llm/complete`, `@codefox/shared/ai` contract v2): the schema in
 * the body, the answer as `{ text, provider: "admin", model, usage }` where `model` is what Admin's routing picked
 * (`model` again). Failures are the gateway's: `overloaded` a 502 (the vendor failed behind it), `refusal` a 422 (the model refused), `down` a 503
 * (`gateway_not_configured`), `refuse` a 403 (`no_feed_secret`), `disabled` a 403 (`app_disabled`), `limited` a 429 (`daily_call_limit_exceeded`).
 *
 * And Admin's `POST /api/llm/status` (`statusOf`): by default Cape's `best` tier routed to `claude-opus-5-5` and `fast`
 * to `claude-haiku-4-5`, every key held, no limit reached; `status` overrides parts of it, and `null` answers 404 — an
 * Admin from before the status route. Status requests are not in `requests` (they are not what left with call data).
 */
export interface LlmRequestSeen { path: string; headers: Record<string, string | undefined>; body: Record<string, unknown> }
export interface FakeLlm {
  url: string; requests: LlmRequestSeen[];
  mode: "ok" | "overloaded" | "down" | "refuse" | "refusal" | "slow" | "disabled" | "limited"; slowMs: number;
  model: string; models: string[]; stopReason: string;
  reply: ((body: Record<string, unknown>) => unknown) | null;
  during: (() => Promise<void>) | null;
  status: Partial<AdminGatewayStatus> | null;
  reset(): void; close(): Promise<void>;
}

/** Admin's status for Cape, as the fake gives it: the defaults with `over` laid on top. */
export function statusOf(over: Partial<AdminGatewayStatus> = {}): AdminGatewayStatus {
  return { v: 1, limit: { allowed: true },
    limits: { enabled: true, dailyCallLimit: 500, dailyCalls: 3, monthlySpendLimitUsd: null, monthlySpendUsd: 0.02, configured: false },
    tiers: [{ tier: "fast", model: "claude-haiku-4-5", configured: true }, { tier: "best", model: "claude-opus-5-5", configured: true },
      { tier: "realtime", model: "claude-haiku-4-5", configured: true }],
    transcription: [{ model: "whisper-large-v3-turbo", configured: true }],
    // Admin says what each audio tier routes to (an Admin from before omits these).
    transcribe: { model: "whisper-large-v3-turbo", configured: true }, speak: { model: "canopylabs/orpheus-v1-english", configured: true }, ...over };
}

/** The enum a request's output schema allows for `suggested_outcome`. */
export function offeredOutcomes(body: Record<string, unknown>): string[] {
  type Schema = { properties?: Record<string, { enum?: string[] }> };
  const schema = (body.output_config as { format?: { schema?: Schema } } | undefined)?.format?.schema ?? (body.schema as { schema?: Schema } | undefined)?.schema;
  return schema?.properties?.suggested_outcome?.enum ?? [];
}

export async function startFakeLlm(): Promise<FakeLlm> {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));
    const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.method === "GET" && url.pathname === "/v1/models") return send(200, { data: fake.models.map(id => ({ id, type: "model" })), has_more: false });
    if (req.method === "POST" && url.pathname === "/api/llm/status")
      return fake.status === null ? send(404, { error: "not_found" }) : send(200, statusOf(fake.status));
    if (req.method !== "POST" || !["/v1/messages", "/api/llm/complete"].includes(url.pathname)) return send(404, { type: "error", error: { type: "not_found_error" } });
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    fake.requests.push({ path: url.pathname, headers, body });
    if (url.pathname === "/api/llm/complete") {
      if (fake.mode === "overloaded") return send(502, { error: "anthropic_529:overloaded_error" });
      if (fake.mode === "down") return send(503, { error: "gateway_not_configured" });
      if (fake.mode === "refuse") return send(403, { error: "no_feed_secret" });
      if (fake.mode === "disabled") return send(403, { error: "app_disabled" });
      if (fake.mode === "limited") return send(429, { error: "daily_call_limit_exceeded" });
      // Admin since stage 10: the model refusing is a 422, not an outage's 502.
      if (fake.mode === "refusal") return send(422, { error: "anthropic_refusal" });
      if (fake.mode === "slow") { await new Promise(r => setTimeout(r, fake.slowMs)); await fake.during?.(); }
      const answer = fake.reply ? fake.reply(body)
        : { summary: ["The customer asked about their order.", "The agent confirmed the delivery date."], suggested_outcome: offeredOutcomes(body)[0] ?? "unknown",
          outcome_confidence: 0.82, follow_up: null, flags: [] };
      return send(200, { v: 2, text: typeof answer === "string" ? answer : JSON.stringify(answer), provider: "admin", model: fake.model,
        usage: { inputTokens: 1800, outputTokens: 240, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 5, truncated: fake.stopReason === "max_tokens" });
    }
    if (fake.mode === "overloaded") return send(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    if (fake.mode === "down") return send(503, { type: "error", error: { type: "api_error" } });
    if (fake.mode === "refuse") return send(400, { type: "error", error: { type: "invalid_request_error" } });
    if (fake.mode === "slow") { await new Promise(r => setTimeout(r, fake.slowMs)); await fake.during?.(); }
    const answer = fake.reply ? fake.reply(body)
      : { summary: ["The customer asked about their order.", "The agent confirmed the delivery date."], suggested_outcome: offeredOutcomes(body)[0] ?? "unknown",
        outcome_confidence: 0.82, follow_up: null, flags: [] };
    const text = typeof answer === "string" ? answer : JSON.stringify(answer);
    send(200, { id: "msg_fake", type: "message", role: "assistant", model: fake.model,
      content: [{ type: "thinking", thinking: "", signature: "fake" }, ...(fake.mode === "refusal" ? [] : [{ type: "text", text }])],
      stop_reason: fake.mode === "refusal" ? "refusal" : fake.stopReason, usage: { input_tokens: 1800, output_tokens: 240, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake: FakeLlm = {
    url: `http://127.0.0.1:${port}`, requests: [], mode: "ok", slowMs: 0, model: "claude-opus-5-5", models: ["claude-opus-5-5"], stopReason: "end_turn", reply: null, during: null, status: {},
    reset() { fake.requests.length = 0; fake.mode = "ok"; fake.slowMs = 0; fake.model = "claude-opus-5-5"; fake.models = ["claude-opus-5-5"]; fake.stopReason = "end_turn"; fake.reply = null; fake.during = null; fake.status = {}; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  return fake;
}
