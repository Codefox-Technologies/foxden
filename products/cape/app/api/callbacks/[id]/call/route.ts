import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { callCallback } from "@/lib/voice/inbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { beforeCallbackDial } from "@/lib/fennec/lookup";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * `POST /api/callbacks/[id]/call` (plan 03 P5): **Call now** on a due callback. One engine decision holds it — two
 * agents never call the same team callback; a personal one is its owner's alone — and makes the dial pad's dial
 * (admission included, its `requested-time` evidence when the callee asked for the time). The console then joins with
 * the token exactly as on the dial pad. The user comes from the session, never the body.
 *   200 { status: "dialling", interactionId, joinToken, expiresAt, to, line }
 *   409 { code: "not_yours" | "not_due" | "closed" } | { code: "already_taken", takenBy } | the dial's own refusals
 *   404 { code: "not_found" }
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  if (!/^cbk_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore });
  const input = await readJson(req, agentRef);
  if (input instanceof Response) return input;
  // Review F4 C1 (D24): Fennec asked about the number first (800 ms at most) — a do-not-call there is in force here.
  await beforeCallbackDial(id).catch(() => {});
  let reply;
  try { reply = await callCallback({ userId: user.id, callbackId: id, ...input }); } catch (error) { return unavailable(error); }
  if (reply.status === "refused") {
    if (reply.reason === "stale_session") return refused(user.id, input, reply.reason);
    if (reply.reason === "callback_not_found") return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
    if (reply.reason === "already_taken") return Response.json({ code: reply.reason, takenBy: reply.detail ? { name: reply.detail } : null }, { status: 409, headers: noStore });
    return Response.json({ code: reply.reason, ...(reply.detail ? { detail: reply.detail } : {}) }, { status: 409, headers: noStore });
  }
  return Response.json({ status: "dialling", interactionId: reply.interactionId, joinToken: reply.joinToken, expiresAt: reply.expiresAt, to: reply.to,
    line: { label: reply.line.label, number: displayCallerNumber(reply.line.e164) } }, { headers: noStore });
}
