import { SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/gateway-key.ts";
import { rateLimitHeaders } from "@/lib/http";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import { problem } from "@codefox/shared/http/problems";
import { requireApiKey } from "./auth";
import type { ApiKeyRow } from "./keys";

/** The constant `api_keys.id` the suite MCP gateway acts under (lib/mcp/suite-auth.ts): the fleet's one keyRef. */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

/** One `api` bucket per key across /api/v1 + /api/mcp (plan 9 ruling 5). */
export const API_LIMIT = { max: 120, windowMs: 60_000 };
/** One `api_destructive` bucket per key for delete_response / unpublish_form
 * and their REST twins — shared across BOTH surfaces so the limit cannot be
 * dodged by switching surface (plan 9 ruling 5). */
export const DESTRUCTIVE_LIMIT = { max: 20, windowMs: 3_600_000 };

/**
 * Auth + rate limit + headers-for-success: the one gate every keyed handler
 * calls first. A refusal comes back as a problem Response to return as-is; a
 * passage carries the key and the RateLimit-* headers the handler must stamp
 * on its response — `Response.json(body, { headers: gate.headers })` — so the
 * headers reach 2xx responses too, not just 429s.
 */
export async function apiGate(
  req: Request,
  need: "read" | "readwrite",
  opts: {
    bucket?: "api" | "api_destructive";
  } = {},
): Promise<{ key: ApiKeyRow; headers: Record<string, string> } | Response> {
  const key = await requireApiKey(req, need);
  if (key instanceof Response) return key;
  return rateGate(key, opts);
}

/**
 * Whose budget a key draws on. A real key is its own; the suite gateway's
 * stand-in row (lib/mcp/suite-auth.ts) carries one constant id for every
 * person it speaks for, so it is split by the user — one admin's calls must
 * not spend another's.
 */
export function rateLimitSubject(key: ApiKeyRow): string {
  return key.id === SUITE_GATEWAY_KEY_ID ? `${key.id}:${key.createdBy}` : key.id;
}

/** The rate-limit half of `apiGate`, for an identity already authenticated. */
export function rateGate(
  key: ApiKeyRow,
  opts: { bucket?: "api" | "api_destructive" } = {},
): { key: ApiKeyRow; headers: Record<string, string> } | Response {
  const bucket = opts.bucket ?? "api";
  const limit = bucket === "api_destructive" ? DESTRUCTIVE_LIMIT : API_LIMIT;
  const info = rateLimitInfo(bucket, rateLimitSubject(key), limit);
  if (!info.ok) {
    // A real RFC 9457 body like every other keyed refusal; `code` stays as the
    // extension member existing clients key on.
    // The detail is what an MCP client shows its model (a 429 never reaches a
    // tool result): the budget, that REST and MCP share it, and how long to
    // wait. Retry-After stays the time to a FULL bucket; one request's worth
    // comes back every windowMs/max.
    const perTokenSeconds = limit.windowMs / limit.max / 1000;
    const nextSeconds = Math.max(1, Math.ceil(info.resetSeconds - (limit.max - 1) * perTokenSeconds));
    const detail =
      `At most ${limit.max} ${bucket === "api_destructive" ? "destructive " : ""}requests per ` +
      `${limit.windowMs / 1000}s per API key, shared by /api/v1 and MCP. The next request is possible in ` +
      `${nextSeconds}s; the whole budget is back in ${info.resetSeconds}s.`;
    return problem(429, "Too many requests", detail, {
      ...rateLimitHeaders(info),
      "retry-after": String(info.resetSeconds),
    }, { code: "rate_limited" });
  }
  return { key, headers: rateLimitHeaders(info) };
}
