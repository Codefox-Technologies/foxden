import { NextResponse } from "next/server";
import {
  MCP_DIRECTIVE_CURSOR_START,
  MCP_EVENT_VERSION,
  type McpDirectivePage,
} from "@codefox/shared/contracts/mcp-events.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { feedRefusal, verifyFeedGet } from "@/lib/feed-request";
import { readDirectives } from "@/modules/mcp-events/service";

/**
 * Producer poll for MCP control directives. HMAC over `${timestamp}.${pathWithQuery}` under the polling app's
 * own secret, as on the access feed. The cursor is in the signed query, so a captured header cannot be
 * replayed against `?since=<head>` to make the stream look empty.
 */
export const dynamic = "force-dynamic";

const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 500;

export async function GET(request: Request) {
  if (env().MCP_DISABLED) {
    return feedRefusal(503, "mcp_disabled", "MCP is switched off on this deployment.");
  }

  const url = new URL(request.url);
  const app = verifyFeedGet(request, url);
  if (app instanceof Response) return app;

  const sinceRaw = url.searchParams.get("since") ?? MCP_DIRECTIVE_CURSOR_START;
  if (!/^\d{20}$/.test(sinceRaw)) {
    return feedRefusal(400, "bad_cursor", "?since= must be a 20-digit zero-padded cursor.");
  }

  const limit = clampLimit(url.searchParams.get("limit"), { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });
  const directives = await readDirectives(db, app, sinceRaw, limit);

  const nextCursor = directives.length > 0
    ? directives[directives.length - 1]!.cursor
    : sinceRaw;

  const page: McpDirectivePage = { v: MCP_EVENT_VERSION, directives, nextCursor };
  return NextResponse.json(page, { headers: { "cache-control": "no-store" } });
}
