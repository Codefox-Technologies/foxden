import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { leaveCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) }).strict();

/**
 * Stage 5c: Leave call — Hang up while another agent is on the call (a consult, a three-way; `02` TX-10). The caller's
 * call goes on: the originator leaving a consult hands the caller over, the colleague leaving ends the consult (the
 * caller stays on the originator's hold), either leaving a three-way leaves the other the call.
 *   200 { ok: true }   409 { code: "not_shared" } (nobody else on the call: Hang up) | not_on_call | the session's own codes
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await leaveCall({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
