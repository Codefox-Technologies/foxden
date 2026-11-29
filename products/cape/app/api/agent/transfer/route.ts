import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { TRANSFER_NOTE_MAX } from "@/lib/engine/transfer";
import { transferCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({
  interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
    z.object({ kind: z.literal("queue"), queueId: z.string().regex(/^que_[A-Za-z0-9]{16}$/) }).strict(),
    // 0018: an allowlisted destination, by id. There is no way to name a number here.
    z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict(),
  ]),
  note: z.string().max(TRANSFER_NOTE_MAX).optional(),
}).strict();

/**
 * Blind transfer (`02` §4.12 TX-3, TX-7, TX-8 anchored external). 202: the engine has ended this
 * agent's leg (the console goes to wrap-up) and the transfer is under way; its
 * outcome arrives as offers (the target's, or a `returned` one back here).
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await transferCall({ userId: user.id, ...input, note: input.note?.trim() || null }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ transferId: reply.transferId }, { status: 202, headers: { "cache-control": "no-store" } });
}
