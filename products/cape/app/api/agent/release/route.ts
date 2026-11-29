import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { releaseAccept } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), reason: z.enum(["no-leg", "line-down"]) }).strict();

/**
 * EC console watchdog: the console's 20 s "Connecting" limit ran out — its browser never reached the call it
 * accepted. Hands the accept back (`releaseAccept`): the caller is offered again at once rather than waiting out
 * the join token and max wait. Idempotent; `joined` says the member did reach the room after all.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await releaseAccept({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ ok: true, joined: reply.joined }, { headers: { "cache-control": "no-store" } });
}
