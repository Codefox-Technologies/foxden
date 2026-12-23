import { z } from "zod/v3";
import { requireApiUser } from "@/lib/auth/require-api-user";
import type { User } from "@/lib/auth/bootstrap";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { sessionGone } from "@/lib/agent/session";
import { adminFix } from "@/lib/outbound/rule-words";

/** The user id comes from the session, never the body. */
export async function consoleUser(req: Request, write: boolean): Promise<User | Response> {
  if (write && !isSameOrigin(req)) return Response.json({ code: "cross_origin" }, { status: 403 });
  return requireApiUser();
}
export const agentRef = z.object({ agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/), generation: z.number().int().positive() }).strict();
export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> {
  try { return schema.parse(await req.json()); }
  catch { return Response.json({ code: "invalid_request" }, { status: 400 }); }
}
/** The engine's own named refusals; anything else is a plain 503. */
const NAMED_503 = ["phone_system_reconnecting", "provider_unconfigured", "softphone_unconfigured", "agent_connection_unsafe"];
export const namedUnavailable = (error: unknown, otherwise: string): string =>
  error instanceof Error && NAMED_503.includes(error.message) ? error.message : otherwise;
export const unavailable = (error?: unknown) => Response.json({ code: namedUnavailable(error, "agent_leg_unavailable") },
  { status: 503, headers: { "cache-control": "no-store" } });
/** `fix` (what to change and where) is for an admin only: agents and leads change no setting. */
export function dialRefusalBody(user: Pick<User, "role">, reason: string, detail?: string | null): { code: string; detail?: string; fix?: string } {
  const fix = user.role === "admin" ? adminFix(reason, detail) : null;
  return { code: reason, ...(detail ? { detail } : {}), ...(fix ? { fix } : {}) };
}
/** Admins only. */
export function notPlacedFix(user: Pick<User, "role">, call: { result: string | null; detail: string | null }): string | null {
  return user.role === "admin" && call.result === "not-placed" && call.detail?.startsWith("provider_country_blocked") ? adminFix("not_placed", call.detail) : null;
}
export async function refused(userId: string, ref: { agentSessionId: string; generation: number }, reason: string): Promise<Response> {
  const body = reason === "stale_session" ? await sessionGone(userId, ref.agentSessionId, ref.generation) : { code: reason };
  return Response.json(body, { status: 409, headers: { "cache-control": "no-store" } });
}
