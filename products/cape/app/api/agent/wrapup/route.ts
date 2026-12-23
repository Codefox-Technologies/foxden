import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { OUTCOME_CODE_PATTERN } from "@/lib/campaigns/types";
import { wrapUpAi } from "@/lib/ai/draft-types";
import { wrapUpCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = agentRef.extend({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), outcome: z.string().regex(OUTCOME_CODE_PATTERN),
  note: z.string().max(500).optional(), markDone: z.boolean().optional(),
  callback: z.object({ dueAt: z.string().datetime({ offset: true }), owner: z.enum(["me", "team"]), requested: z.boolean() }).strict().optional(),
  // What the AI draft did on this wrap-up: ids and booleans only, never its text.
  ai: wrapUpAi.optional(),
  // The engine refuses one that isn't the call's own (`wrong_outcome_set`). Optional so a tab still running an older
  // console can save a built-in-set call.
  outcomeSetId: z.string().min(1).max(64).optional(), outcomeSetVersion: z.number().int().min(1).optional(),
  optOut: z.boolean().optional() }).strict();

/** When the callback's time can't be kept, nothing is recorded. */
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
