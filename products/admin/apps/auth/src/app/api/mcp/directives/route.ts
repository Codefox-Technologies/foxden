import { NextResponse } from "next/server";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import {
  DEFAULT_MAX_SKEW_SECONDS,
  TIMESTAMP_HEADER,
  feedSigningPayload,
} from "@codefox/shared/contracts/feed-client.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import {
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  type McpDirectivePage,
} from "@codefox/shared/contracts/mcp-events.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { env, feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { readDirectives } from "@/modules/mcp-events/service";

/**
 * Producer poll for MCP control directives.
 *
 * GET, HMAC over `${timestamp}.${pathWithQuery}` under the polling app's own
 * secret — same shape as the access-change feed on purpose. Producers already
 * have this signing pattern in `feed-client.ts`; the MCP directive poll
 * reuses it verbatim so a producer's fetch layer is one function, not two.
 *
 * The cursor is signed as part of the query string, so a captured header
 * cannot be replayed against `?since=<head>` to make the directive stream
 * look empty and stall a consumer's applier forever. Exactly the same class
 * of attack the access feed's cursor-signing guards against.
 */
export const dynamic = "force-dynamic";

const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 500;

export async function GET(request: Request) {
  if (env().MCP_DISABLED) {
    return refuse(503, "mcp_disabled", "MCP is switched off on this deployment.");
  }

  const url = new URL(request.url);
  const app = url.searchParams.get("app");
  if (!app || !APP_IDS.includes(app as AppId)) {
    return refuse(400, "unknown_app", "?app= must name a known product.");
  }

  if (!feedSecretFor(app)) {
    return refuse(403, "no_feed_secret", `no feed credential is issued for ${app}.`);
  }

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  }

  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return refuse(401, "stale_request", "request timestamp is outside the allowed window.");
  }

  const pathWithQuery = url.pathname + url.search;
  if (!verifyFeedSignature(
    app,
    feedSigningPayload(timestamp, pathWithQuery),
    request.headers.get(SIGNATURE_HEADER),
  )) {
    return refuse(401, "bad_signature", "signature did not verify.");
  }

  const sinceRaw = url.searchParams.get("since") ?? MCP_DIRECTIVE_CURSOR_START;
  if (!/^\d{20}$/.test(sinceRaw)) {
    return refuse(400, "bad_cursor", "?since= must be a 20-digit zero-padded cursor.");
  }

  const limit = clampLimit(url.searchParams.get("limit"), { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });
  const directives = await readDirectives(db, app as AppId, sinceRaw, limit);

  const nextCursor = directives.length > 0
    ? directives[directives.length - 1]!.cursor
    : sinceRaw;

  const page: McpDirectivePage = { v: MCP_EVENT_VERSION, directives, nextCursor };
  return NextResponse.json(page, { headers: { "cache-control": "no-store" } });
}

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
