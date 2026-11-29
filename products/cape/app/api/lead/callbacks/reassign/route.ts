import { z } from "zod/v3";
import { requestMeta } from "@/lib/admin/access-log";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { unavailable } from "@/lib/agent/api";
import { reassignCallbacksCall } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = z.object({ ids: z.array(z.string().regex(/^cbk_[A-Za-z0-9]{16}$/)).min(1).max(200),
  to: z.discriminatedUnion("kind", [z.object({ kind: z.literal("team") }).strict(),
    z.object({ kind: z.literal("user"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict()]) }).strict();

/**
 * Plan 03 P5: a lead's bulk reassign — open callbacks to the team, or to one member. All of them or none, one engine
 * decision with its access-log row (`lead.callback_reassign`).
 *   200 { ok: true, reassigned } · 409 { code: "not_reassignable", ids } | { code: "unknown_agent" }
 */
export async function POST(req: Request) {
  const lead = await requireRole(req, "lead", true);
  if (lead instanceof Response) return lead;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  let reply;
  try { reply = await reassignCallbacksCall({ byUserId: lead.id, ids: input.ids, to: input.to, ...requestMeta(req) }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") return json(reply.reason === "not_reassignable" ? { code: reply.reason, ids: reply.ids } : { code: reply.reason }, 409);
  return json({ ok: true, reassigned: reply.reassigned });
}
