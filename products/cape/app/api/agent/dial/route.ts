import { z } from "zod/v3";
import { agentRef, consoleUser, dialRefusalBody, namedUnavailable, readJson, refused, unavailable } from "@/lib/agent/api";
import { dialCall } from "@/lib/voice/inbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { beforeDial } from "@/lib/fennec/lookup";
import { claimCallRequest, settleCallRequest } from "@/lib/outbound/call-requests";

export const dynamic = "force-dynamic";

const dial = agentRef.extend({
  to: z.string().min(1).max(40),
  fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional(),
  // The dial pad's choice (plan 03 P3): Returning a call · Service · Sales. Whether the agent's team may make it is
  // the admission's rule 7 (Settings → Calling), never this route's.
  purpose: z.enum(["reply", "service", "sales"]),
  // Review I4: the dial pad, or a worklist item the dial decision checks itself (this client's, its caller the number,
  // open or hers). Lists and callbacks are later phases' own paths, never the browser's claim.
  source: z.enum(["dialpad", "worklist", "fennec"]),
  // Stage 9 (plan 06 P4): a `fennec` dial names the Fennec contact (an id, up to 120 characters).
  sourceRef: z.string().max(120).nullable().optional(),
  callRequestId: z.string().regex(/^clr_[A-Za-z0-9]{16}$/).optional(),
}).strict();

/**
 * Plan 03 P1: an outbound call. The engine decides (`dialDecision`: admission, the interaction, the agent's room, the
 * attempt, a join token); the console then connects with the token exactly as it does on an accept, and the customer
 * is dialled once the agent is confirmed in her room. Refused with 409 and the reason — `outbound_off` (unset =
 * refused), `outbound_unsupported` (a line whose outbound calls are unproven), `admission_refused` / `bounds` with the rule as `detail`, `busy`,
 * `stale_session`.
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, dial);
  if (body instanceof Response) return body;
  const { callRequestId, ...asked } = body;
  let args = asked;
  if (callRequestId) {
    const request = await claimCallRequest(callRequestId, user.id);
    if (!request) return Response.json({ code: "request_gone" }, { status: 409, headers: { "cache-control": "no-store" } });
    args = { ...asked, to: request.to, purpose: request.purpose, fromNumberId: request.fromNumberId,
      ...(request.fennecContactId ? { source: "fennec" as const, sourceRef: request.fennecContactId } : { source: "dialpad" as const, sourceRef: null }) };
  }
  const settle = (outcome: { interactionId: string } | { reason: string }) => callRequestId ? settleCallRequest(callRequestId, outcome) : undefined;
  // Plan 06 P3 (D24): who Fennec has on the number, asked first (800 ms at most) — a do-not-call there is in force here.
  await beforeDial(user.id, args.to).catch(() => {});
  let reply;
  try { reply = await dialCall({ userId: user.id, ...args }); } catch (error) { await settle({ reason: namedUnavailable(error, "agent_leg_unavailable") }); return unavailable(error); }
  if (reply.status === "refused") {
    await settle({ reason: reply.detail ? `${reply.reason}: ${reply.detail}` : reply.reason });
    if (reply.reason === "stale_session") return refused(user.id, args, reply.reason);
    return Response.json(dialRefusalBody(user, reply.reason, reply.detail), { status: 409, headers: { "cache-control": "no-store" } });
  }
  await settle({ interactionId: reply.interactionId });
  return Response.json({ status: "dialling", interactionId: reply.interactionId, joinToken: reply.joinToken, expiresAt: reply.expiresAt, to: reply.to,
    line: { label: reply.line.label, number: displayCallerNumber(reply.line.e164) } },
    { headers: { "cache-control": "no-store" } });
}
