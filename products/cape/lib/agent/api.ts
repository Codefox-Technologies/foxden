import { z } from "zod/v3";
import { requireApiUser } from "@/lib/auth/require-api-user";
import type { User } from "@/lib/auth/bootstrap";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { sessionGone } from "@/lib/agent/session";
import { adminFix } from "@/lib/outbound/rule-words";

/** The console's routes share one guard: a signed-in user and, for writes, a
 * same-origin request. The user id comes from the session, never the body. */
export async function consoleUser(req: Request, write: boolean): Promise<User | Response> {
  if (write && !isSameOrigin(req)) return Response.json({ code: "cross_origin" }, { status: 403 });
  return requireApiUser();
}
export const agentRef = z.object({ agentSessionId: z.string().regex(/^ses_[A-Za-z0-9]{16}$/), generation: z.number().int().positive() }).strict();
export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> {
  try { return schema.parse(await req.json()); }
  catch { return Response.json({ code: "invalid_request" }, { status: 400 }); }
}
/** A console route's 503. Full review m5: `phone_system_reconnecting` while the engine's takeover inventory runs (`rpc`);
 * review F5: `provider_unconfigured` while no phone provider is connected (the idle engine, F1b I7); driver parity:
 * `softphone_unconfigured` on a line with no join app (Twilio's TWILIO_TWIML_APP_SID). */
const NAMED_503 = ["phone_system_reconnecting", "provider_unconfigured", "softphone_unconfigured", "agent_connection_unsafe"];
export const namedUnavailable = (error: unknown, otherwise: string): string =>
  error instanceof Error && NAMED_503.includes(error.message) ? error.message : otherwise;
export const unavailable = (error?: unknown) => Response.json({ code: namedUnavailable(error, "agent_leg_unavailable") },
  { status: 503, headers: { "cache-control": "no-store" } });
/**
 * 0081: a dial's 409 body — the refusal's `code` and its rule (`detail`) for the agent's words, and, for an admin, `fix`:
 * what to change and where (`adminFix`). Agents and leads change no setting, so theirs carries none.
 */
export function dialRefusalBody(user: Pick<User, "role">, reason: string, detail?: string | null): { code: string; detail?: string; fix?: string } {
  const fix = user.role === "admin" ? adminFix(reason, detail) : null;
  return { code: reason, ...(detail ? { detail } : {}), ...(fix ? { fix } : {}) };
}
/**
 * The same for a dialled call that was not placed after all (`outboundState`'s `detail`) — today only the
 * phone provider refusing the country (`provider_country_blocked:<ISO>`, Twilio's geo permissions) has a fix. Admins only.
 */
export function notPlacedFix(user: Pick<User, "role">, call: { result: string | null; detail: string | null }): string | null {
  return user.role === "admin" && call.result === "not-placed" && call.detail?.startsWith("provider_country_blocked") ? adminFix("not_placed", call.detail) : null;
}
/** A console route's 409. A session that is no longer current says why (0017):
 * `forced_offline` with the reason and the lead, or `stale_session`. */
export async function refused(userId: string, ref: { agentSessionId: string; generation: number }, reason: string): Promise<Response> {
  const body = reason === "stale_session" ? await sessionGone(userId, ref.agentSessionId, ref.generation) : { code: reason };
  return Response.json(body, { status: 409, headers: { "cache-control": "no-store" } });
}
