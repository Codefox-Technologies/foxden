import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { OUTCOME_CODE_PATTERN } from "@/lib/campaigns/types";
import { wrapUpAi } from "@/lib/ai/draft-types";
import { wrapUpCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), outcome: z.string().regex(OUTCOME_CODE_PATTERN),
  note: z.string().max(500).optional(), markDone: z.boolean().optional(),
  // Plan 03 P5: a callback booked on this call ("Call back later", or an inbound "Follow up").
  callback: z.object({ dueAt: z.string().datetime({ offset: true }), owner: z.enum(["me", "team"]), requested: z.boolean() }).strict().optional(),
  // Plan 05 A3: what the AI draft did on this wrap-up — ids and booleans only, never its text.
  ai: wrapUpAi.optional(),
  // 8b-2 review I1: the set and version the agent was shown — the engine refuses one that isn't the call's own (`wrong_outcome_set`).
  // Optional so a tab still running an older console can save a built-in-set call; on a campaign's own set the engine refuses
  // a wrap-up without them. The console always sends them.
  outcomeSetId: z.string().min(1).max(64).optional(), outcomeSetVersion: z.number().int().min(1).optional(),
  // Review F4 M4: an inbound caller asked not to be called again.
  optOut: z.boolean().optional() }).strict();

/**
 * Manual wrap-up, recorded by the engine as an event: the provisional M1 set on an inbound call, plan 03 P2's outbound
 * set on an outbound one — plan 03 P7: the call's own set, a campaign's in the version it was dialled under; any value
 * outside it is refused `wrong_outcome_set` with the call's direction as `set` (`GET /api/agent/outcome-set` gives the set). `markDone` finishes the
 * worklist item a call back returned; "Do not call" puts the number on the do-not-call list in the same decision.
 * Plan 03 P5: `callback` books a callback in the same decision — 409 `callback_refused` with the `reason` when its time
 * can't be kept, and then nothing is recorded; `markDone` on a call that dialled a callback closes it (else it's due again).
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await wrapUpCall({ userId: user.id, ...input, note: input.note?.trim() || null }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "wrong_outcome_set") return Response.json({ code: reply.reason, set: reply.set }, { status: 409, headers: { "cache-control": "no-store" } });
    if (reply.reason === "callback_refused") return Response.json({ code: reply.reason, reason: reply.detail }, { status: 409, headers: { "cache-control": "no-store" } });
    return refused(user.id, input, reply.reason);
  }
  return Response.json({ ok: true, ...(reply.markedDone !== undefined ? { markedDone: !!reply.markedDone } : {}), ...(reply.callbackId ? { callbackId: reply.callbackId } : {}) },
    { headers: { "cache-control": "no-store" } });
}
