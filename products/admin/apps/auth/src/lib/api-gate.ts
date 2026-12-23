import { problem } from "@codefox/shared/http/problems.ts";
import { API_KEY_LIMIT, nextCallSeconds, rateLimitHeaders, rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { authenticateSuiteKey, type SuiteCaller } from "@/modules/mcp-keys/service";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import { ToolCache } from "@/suite-mcp/gateway";
import type { GatewayDeps } from "@/suite-mcp/types";

const cache = new ToolCache();
const NO_STORE = { "cache-control": "no-store" };

/**
 * Who is calling `/api/v1`: an agent, by its `cfs_` key. A person's key belongs to the assistant they connected and opens
 * the gateway only, so nobody's own access ends up in a script. The budget is the agent's, however many keys it holds:
 * one may ask for a new short-lived key as often as it likes (`client_credentials`).
 */
export async function apiCaller(request: Request): Promise<{ caller: SuiteCaller; deps: GatewayDeps; headers: Record<string, string> } | Response> {
  if (env().MCP_DISABLED) return problem(503, "Service unavailable", "The API is switched off on this server.", NO_STORE, { code: "api_disabled" });
  const token = readMcpCredential((name) => request.headers.get(name));
  const caller = token ? await authenticateSuiteKey(db, token) : null;
  if (!caller) {
    return problem(401, "Unauthorized", "Send an agent's key as `Authorization: Bearer cfs_…`. This one is missing, unknown, expired or revoked.", { ...NO_STORE, "www-authenticate": 'Bearer realm="foxden"' }, { code: "unauthorized" });
  }
  if (caller.kind !== "agent") {
    return problem(403, "Forbidden", "This key is a person's assistant's. An Owner makes a key for an agent on its page in Admin.", NO_STORE, { code: "agent_key_required" });
  }
  const limit = rateLimitInfo("api", caller.identityId, API_KEY_LIMIT);
  const headers = { ...NO_STORE, ...rateLimitHeaders(limit) };
  if (!limit.ok) {
    const next = nextCallSeconds(limit, API_KEY_LIMIT);
    return problem(429, "Too many requests", `At most ${limit.limit} calls a minute for one agent. The next is possible in ${next}s.`, { ...headers, "retry-after": String(next) }, { code: "rate_limited" });
  }
  return { caller, deps: suiteGatewayDeps(caller, { cache, assistant: true, signal: request.signal }), headers };
}
