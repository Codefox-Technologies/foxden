import "server-only";
import { NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { currentBrowserSid, getCurrentIdentity } from "@/lib/session";
import { recordSuiteSessionSeen } from "@/modules/suite-read/presence";
import { allowedOrigins } from "@/suite-mcp/palette";

/**
 * Every product's bell calls this from the browser with the person's Admin session cookie (`SameSite=Lax`).
 * CORS answers only the suite's own origins, and a write from any other origin is refused outright: the second
 * lock beside the cookie.
 */

const METHODS = "GET, POST, PATCH, DELETE, OPTIONS";

function origins(): Set<string> {
  return allowedOrigins(env() as unknown as Record<string, string | undefined>);
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  const base: Record<string, string> = { "cache-control": "no-store", vary: "Origin" };
  if (!origin || !origins().has(origin)) return base;
  return {
    ...base,
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": METHODS,
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
  };
}

export const preflight = (request: Request) => new NextResponse(null, { status: 204, headers: corsHeaders(request) });

export const answer = (request: Request, body: unknown, status = 200) => NextResponse.json(body, { status, headers: corsHeaders(request) });

/**
 * A write must come from a suite origin (or say same-origin in Fetch Metadata); a read may come from anywhere
 * the cookie reaches, since CORS keeps the answer from any other page.
 */
export async function whoAsks(request: Request): Promise<{ identityId: string } | Response> {
  if (request.method !== "GET") {
    const origin = request.headers.get("origin");
    const sameSite = request.headers.get("sec-fetch-site") === "same-origin";
    if (!(origin ? origins().has(origin) : sameSite)) return answer(request, { error: "forbidden" }, 403);
  }
  const who = await getCurrentIdentity();
  if (!who) return answer(request, { error: "unauthorized" }, 401);
  // The person is at a suite screen in this browser now: what a requester's `session` presence is held to.
  const sid = await currentBrowserSid().catch(() => null);
  if (sid) {
    await recordSuiteSessionSeen(db, sid, who.identityId).catch((error) => {
      console.warn(`[suite-inbox] could not record the session seen: ${String(error).slice(0, 200)}`);
    });
  }
  return { identityId: who.identityId };
}

/** Undefined for "all of them", null for a body that is neither. */
export async function readIds(request: Request): Promise<string[] | undefined | null> {
  const text = await request.text();
  if (!text) return undefined;
  try {
    const ids = (JSON.parse(text) as { ids?: unknown }).ids;
    if (ids === undefined) return undefined;
    return Array.isArray(ids) && ids.length <= 500 && ids.every((id) => typeof id === "string") ? ids : null;
  } catch {
    return null;
  }
}
