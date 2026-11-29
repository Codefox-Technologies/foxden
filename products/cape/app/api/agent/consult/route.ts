import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { CONSULT_NOTE_MAX } from "@/lib/engine/consult";
import { consultColleague } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({
  interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/),
  // Plan 04 Phase 2: a colleague; stage 5f: an allowlisted outside number, by its id. There is no way to name a number here.
  target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
    z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict()]),
  note: z.string().max(CONSULT_NOTE_MAX).optional(),
}).strict();

/**
 * Stage 5c: consult a colleague before handing the caller over (`02` TX-9). 202: the engine has put the caller on
 * hold and offered the call to the colleague alone; how it goes rides `GET /api/agent/status` (`consult`).
 *   409 { code: "consult_unproven" } on a line where a held caller is not proven cut off from the room, and
 *   not_your_call | call_ended | not_connected | target_unavailable | consult_open | the session's own codes. Stage 5f,
 *   an outside number: consult_external_unproven (not proven on this line yet) | rate_unavailable | outside_limit.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await consultColleague({ userId: user.id, ...input, note: input.note?.trim() || null }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return refused(user.id, input, reply.reason);
  return Response.json({ consultId: reply.consultId }, { status: 202, headers: { "cache-control": "no-store" } });
}
