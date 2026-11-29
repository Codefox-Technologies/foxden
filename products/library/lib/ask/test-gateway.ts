/**
 * A stand-in for Foxden Admin's AI gateway, for Ask's tests and e2e (never used by the app): it records every
 * payload it is sent, exactly as sent, and answers the way the real gateway does (`POST /api/llm/complete`, contract
 * v2). By default `fast` answers a search of the question's words, and `best` answers one claim per passage, quoting
 * the start of its first line; a test passes its own `answer` to say anything else, or a status to refuse.
 *
 * It is a `fetch` (`fetchImpl`, for lib/ask/answer.ts's deps) and, for e2e, an HTTP server (`listen`).
 */
import { createServer, type Server } from "node:http";
import { parseEnv, type Env } from "@/lib/config/env";

export interface GatewayCall {
  tier: "fast" | "best";
  system: string;
  user: string;
  externalUserId?: string;
  /** The ceiling asked for, and whether a JSON schema was sent with it. */
  maxTokens: number;
  schema: boolean;
  /** The request body, character for character. */
  raw: string;
}

export interface SentPassage {
  n: number;
  page: string;
  text: string;
}

/**
 * What `answer` may say: a reply the model wrote, or a refusal with a status and Admin's body. A string reply is the
 * model's text exactly as it wrote it (the real model's text is not always the JSON it was asked for: production);
 * anything else is written as JSON. `truncated` is Admin saying the model stopped at its ceiling, and
 * `outputTokens` what it says the answer took (the reply's length when not given).
 */
export type GatewayReply = { reply: unknown; truncated?: boolean; outputTokens?: number } | { status: number; body: unknown };

/** Admin's status answer (`POST /api/llm/status`, contract v1) for a gateway holding a key for both of Library's tiers. */
const READY_STATUS = {
  v: 1,
  limit: { allowed: true },
  limits: { enabled: true, dailyCallLimit: 1000, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
  tiers: [
    { tier: "fast", model: "fake-model", configured: true },
    { tier: "best", model: "fake-model", configured: true },
  ],
  transcription: [],
};

export const FAKE_ADMIN_ORIGIN = "http://admin.ask.test";
export const FAKE_FEED_SECRET = "ask-test-feed-secret-of-at-least-32-characters";

/** The passages a payload carries, as lib/ask/context.ts writes them. */
export function passagesIn(user: string): SentPassage[] {
  return [...user.matchAll(/<passage n="(\d+)" page="([^"]*)" space="[^"]*"(?: from="ask")?>\n([\s\S]*?)\n<\/passage>/g)].map((m) => ({ n: Number(m[1]), page: m[2]!, text: m[3]! }));
}

/** The default reply: a search of every word asked (fast), or a claim per passage quoting the start of its first line (best). */
export function defaultReply(call: GatewayCall): unknown {
  if (call.tier === "fast") return { search: call.user.replace(/^Earlier questions:|Latest question:/gm, " ") };
  return {
    claims: passagesIn(call.user).map((p) => ({
      text: `${p.page} says so.`,
      citations: [{ passage: p.n, quote: (p.text.split("\n").find((l) => l.trim().length >= 3) ?? p.text).trim().slice(0, 48).trim() }],
    })),
  };
}

export interface FakeGateway {
  calls: GatewayCall[];
  fetchImpl: typeof fetch;
  /** An environment connected to this gateway (Admin's origin and Library's feed secret), with `over` on top. */
  env(over?: Record<string, string>): Env;
  /** Serves the gateway over HTTP on 127.0.0.1:`port`; resolves to its stopper. */
  listen(port: number): Promise<() => Promise<void>>;
}

export function fakeGateway(answer: (call: GatewayCall) => GatewayReply | Promise<GatewayReply> = (call) => ({ reply: defaultReply(call) })): FakeGateway {
  const calls: GatewayCall[] = [];
  const handle = async (raw: string): Promise<{ status: number; body: unknown }> => {
    const body = JSON.parse(raw) as { tier: "fast" | "best"; system: string; user: string; externalUserId?: string; maxTokens: number; schema?: unknown };
    const call: GatewayCall = { tier: body.tier, system: body.system, user: body.user, externalUserId: body.externalUserId, maxTokens: body.maxTokens, schema: body.schema !== undefined, raw };
    calls.push(call);
    const said = await answer(call);
    if ("status" in said) return said;
    const text = typeof said.reply === "string" ? said.reply : JSON.stringify(said.reply);
    return { status: 200, body: { v: 2, text, provider: "fake", model: "fake-model", usage: { inputTokens: body.user.length, outputTokens: said.outputTokens ?? text.length, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 7, ...(said.truncated ? { truncated: true } : {}) } };
  };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    // Admin's readiness probe (`POST /api/llm/status`): it holds a key for both tiers. Not a model call, so not recorded.
    if (String(url).endsWith("/api/llm/status")) return new Response(JSON.stringify(READY_STATUS), { status: 200, headers: { "content-type": "application/json" } });
    const { status, body } = await handle(String(init.body));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return {
    calls,
    fetchImpl,
    env: (over = {}) =>
      parseEnv({
        DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test",
        BASE_URL: "http://127.0.0.1:3480",
        APP_SECRET: "a-secret-of-at-least-thirty-two-characters",
        CODEFOX_AUTH_ORIGIN: FAKE_ADMIN_ORIGIN,
        CODEFOX_AUTH_FEED_SECRET: FAKE_FEED_SECRET,
        ...over,
      }),
    listen: (port) =>
      new Promise((resolve) => {
        const server: Server = createServer((req, res) => {
          let raw = "";
          req.on("data", (c) => (raw += c));
          req.on("end", async () => {
            if (req.method === "POST" && req.url === "/api/llm/status") {
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(READY_STATUS));
              return;
            }
            if (req.method !== "POST" || req.url !== "/api/llm/complete") {
              res.writeHead(404).end();
              return;
            }
            const { status, body } = await handle(raw);
            res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
          });
        });
        server.listen(port, "127.0.0.1", () => resolve(() => new Promise((done) => server.close(() => done()))));
      }),
  };
}
