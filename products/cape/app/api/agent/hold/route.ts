import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { holdCustomer } from "@/lib/voice/inbound";
import { agentHold } from "@/lib/agent/session";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), hold: z.boolean() }).strict();

/**
 * Hold / Resume the caller (`03` §1.5): an engine decision; `held` is what was decided, the provider confirms it later.
 * A hold also says how long until the 1-hour cap (`capInSeconds`, the database's clock — see `agentHold`), so the
 * console's dial starts from the server's count; `null` when no capped agent hold is open (a resume, or a race).
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await holdCustomer({ userId: user.id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  const hold = reply.held ? await agentHold(input.agentSessionId).catch(() => null) : null;
  const capInSeconds = hold && "capInSeconds" in hold ? hold.capInSeconds : null;
  return Response.json({ ok: true, held: reply.held, capInSeconds }, { headers: { "cache-control": "no-store" } });
}
