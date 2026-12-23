import { cookies } from "next/headers";
import { z } from "zod/v3";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import { isSameOrigin } from "@/lib/auth/cookies";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { liveRuntime, liveStopping } from "@/lib/live/runtime";

const BODY = z.object({ stream: z.string().min(1).max(64), ids: z.array(z.string().uuid()).max(500) });

/**
 * POST {stream, ids} → remembers, on this session's open stream, the records
 * the page is showing that the session can read now, so it is sent `revoked`
 * if it loses one. Always 204: the answer says nothing about the ids.
 */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return Response.json({ error: { code: "forbidden", message: "Bad origin." } }, { status: 403 });
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return Response.json({ error: { code: "unauthenticated", message: "Sign in first." } }, { status: 401 });
  const r = await readJson(req, 64 * 1024);
  const p = r.ok ? BODY.safeParse(r.value) : null;
  if (!p?.success) return Response.json({ error: { code: "validation", message: "Send {stream, ids}." } }, { status: 400 });
  // Stopping: every stream is closed, and a call must not start the runtime again.
  if (!liveStopping()) await liveRuntime().hub.watch(p.data.stream, sha256Hex(token), p.data.ids);
  return new Response(null, { status: 204 });
}
