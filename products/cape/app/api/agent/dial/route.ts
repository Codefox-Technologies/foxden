import { z } from "zod/v3";
import { agentRef, consoleUser, dialRefusalBody, namedUnavailable, readJson, refused, unavailable } from "@/lib/agent/api";
import { dialCall } from "@/lib/voice/inbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { beforeDial } from "@/lib/fennec/lookup";
import { claimCallRequest, settleCallRequest } from "@/lib/outbound/call-requests";
import { currentAgentSession } from "@/lib/agent/session";
import { dialLine } from "@/lib/engine/outbound";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

const dial = agentRef.extend({
  to: z.string().min(1).max(40),
  fromNumberId: z.string().regex(/^num_[A-Za-z0-9_]{1,40}$/).nullable().optional(),
  // Whether the agent's team may make it is the admission's rule, never this route's.
  purpose: z.enum(["reply", "service", "sales"]),
  // Checked by the dial decision itself. Lists and callbacks have their own paths, never the browser's claim.
  source: z.enum(["dialpad", "worklist", "fennec"]),
  sourceRef: z.string().max(120).nullable().optional(),
  callRequestId: z.string().regex(/^clr_[A-Za-z0-9]{16}$/).optional(),
  // The call goes out on one of that client's numbers, never another client's (`dialLine`).
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).nullable().optional(),
}).strict();

/** `outbound_off` includes unset: unset = refused. */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, dial);
  if (body instanceof Response) return body;
  const { callRequestId, clientId, ...asked } = body;
  let args = asked;
  if (clientId && !callRequestId) {
    const session = await currentAgentSession(user.id, asked.agentSessionId, asked.generation);
    if (!session) return refused(user.id, asked, "stale_session");
    const line = await dialLine(db, session.tenantId, asked.fromNumberId ?? null, asked.to, clientId);
    if (!line) return Response.json({ code: asked.fromNumberId ? "not_clients_line" : "no_client_line" }, { status: 409, headers: { "cache-control": "no-store" } });
    args = { ...asked, fromNumberId: line.id };
  }
  if (callRequestId) {
    const request = await claimCallRequest(callRequestId, user.id);
    if (!request) return Response.json({ code: "request_gone" }, { status: 409, headers: { "cache-control": "no-store" } });
    args = { ...asked, to: request.to, purpose: request.purpose, fromNumberId: request.fromNumberId,
      ...(request.fennecContactId ? { source: "fennec" as const, sourceRef: request.fennecContactId } : { source: "dialpad" as const, sourceRef: null }) };
  }
  const settle = (outcome: { interactionId: string } | { reason: string }) => callRequestId ? settleCallRequest(callRequestId, outcome) : undefined;
  // Who Fennec has on the number, asked first (800 ms at most): a do-not-call there is in force here.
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
