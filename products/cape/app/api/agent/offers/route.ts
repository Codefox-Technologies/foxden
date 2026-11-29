import { agentAway, currentAgentSession, listOffers, noteAssignmentDelivery, noteTransferAlerting, pendingOffline, touchAgentSession } from "@/lib/agent/session";
import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { noteConsultAlerting } from "@/lib/engine/consult";
import { pendingCallRequest } from "@/lib/outbound/call-requests";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  if (!ref.success) return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  await touchAgentSession(session.id);
  const offers = await listOffers(session.tenantId, user.id);
  await noteTransferAlerting(user.id, offers.filter(o => o.transfer).map(o => o.interactionId));
  // Stage 5c: a colleague's consult ask, handed over by this poll as the card shown (the first offer), starts its 20 s to answer (TX-4).
  await noteConsultAlerting(user.id, offers[0]?.consult ? [offers[0].interactionId] : []);
  // Plan 04 Phase 1: a lead's assignment is delivered when this poll hands it over; Away (missed calls) rides the poll.
  await noteAssignmentDelivery(session.id, offers.filter(o => o.assignment).map(o => o.interactionId));
  return Response.json({ offers: offers.map(o => ({ ...o, waitingSince: o.waitingSince.toISOString() })), pendingOffline: await pendingOffline(user.id),
    away: await agentAway(session.id),
    callRequest: await pendingCallRequest(user.id, session.id) }, { headers: { "cache-control": "no-store" } });
}
