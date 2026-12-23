import { DESTRUCTIVE_LIMIT, rateLimitSubject } from "@/lib/api/gate";
import { rateLimitInfo, rateLimitRefund } from "@codefox/shared/http/rate-limit";
import type { McpKeyCtx } from "./server";

/**
 * The audit identity of every MCP mutation (plan 9 ruling 10): an MCP call, made by the user the
 * codefox gateway's token names (the key's creator), so Activity can name who: the agent identity, or
 * the person whose AI it was. The key itself is the gateway's one stand-in (`codefox_gateway`) and names
 * nobody; its label stays in each row's `keyLabel`.
 */
export function mcpActor(ctx: McpKeyCtx) {
  return { type: "mcp", id: ctx.key.createdBy } as const;
}

/**
 * Ruling 5: everything here that deletes or closes draws on ONE `api_destructive` bucket per key, shared
 * with the REST twins (same bucket id + key id, so the 20/h limit spans both surfaces) and by the tools and the
 * folders alike. The refusal, naming the retry window, or null to go on: never a 429, the transport's own rate limit
 * already passed.
 */
export function destructiveTrip(ctx: McpKeyCtx): string | null {
  const info = rateLimitInfo("api_destructive", rateLimitSubject(ctx.key), DESTRUCTIVE_LIMIT);
  if (info.ok) return null;
  // A token bucket: one call's worth comes back every windowMs/max (3 min), the
  // whole budget after resetSeconds. The model needs the first number to wait
  // and the second to plan a batch.
  const perTokenSeconds = DESTRUCTIVE_LIMIT.windowMs / DESTRUCTIVE_LIMIT.max / 1000;
  const nextSeconds = Math.max(1, Math.ceil(info.resetSeconds - (DESTRUCTIVE_LIMIT.max - 1) * perTokenSeconds));
  return (
    `Rate limited (destructive_rate_limited): this key has used its ${DESTRUCTIVE_LIMIT.max} destructive calls ` +
    `per hour, shared with the REST API, and nothing was changed. The next call is possible in ${nextSeconds}s ` +
    `(one call's budget refills every ${perTokenSeconds}s; the whole budget in ${info.resetSeconds}s). ` +
    "Calling sooner is refused the same way."
  );
}

/**
 * Each destructive handler checks its arguments (and that the target exists)
 * BEFORE drawing on the bucket, so a typo'd id costs nothing. A miss the
 * service only discovers after the draw (a row gone between check and act)
 * hands the token back: the budget counts things destroyed, not attempts.
 */
export function destructiveRefund(ctx: McpKeyCtx): void {
  rateLimitRefund("api_destructive", rateLimitSubject(ctx.key));
}
