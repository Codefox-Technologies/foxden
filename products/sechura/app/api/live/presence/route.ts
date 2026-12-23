import { cookies } from "next/headers";
import { z } from "zod/v3";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import { isSameOrigin } from "@/lib/auth/cookies";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { PresenceState } from "@/lib/live/presence";
import { liveRuntime, liveStopping } from "@/lib/live/runtime";

const BODY = z.object({ stream: z.string().min(1).max(64), state: PresenceState }).strict();

/**
 * Who else is told is decided for each of them by the hub (lib/live/presence.ts). Always 204: the answer says
 * nothing about the ids sent.
 */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return Response.json({ error: { code: "forbidden", message: "Bad origin." } }, { status: 403 });
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return Response.json({ error: { code: "unauthenticated", message: "Sign in first." } }, { status: 401 });
  const r = await readJson(req, 8 * 1024);
  const p = r.ok ? BODY.safeParse(r.value) : null;
  if (!p?.success) return Response.json({ error: { code: "validation", message: "Send {stream, state}." } }, { status: 400 });
  if (!liveStopping()) await liveRuntime().hub.presence(p.data.stream, sha256Hex(token), p.data.state);
  return new Response(null, { status: 204 });
}
