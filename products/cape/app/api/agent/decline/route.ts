import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { declineOffer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/) }).strict();

/**
 * Decline an offer (TX-6 "refuses"): a transfer target's decline fails the
 * transfer at once and starts the return path; an ordinary queue offer is
 * hidden from this agent for 60 s. Idempotent — declining an offer that has
 * already gone is still 200.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await declineOffer({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
