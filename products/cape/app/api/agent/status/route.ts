import { agentHold, agentLeg, currentAgentSession, pendingOffline, touchAgentSession } from "@/lib/agent/session";
import { agentRef, consoleUser, notPlacedFix, refused } from "@/lib/agent/api";
import { outboundState } from "@/lib/engine/outbound";
import { displayCallerNumber } from "@/lib/calls/display";
import { readConsultView } from "@/lib/engine/consult";
import { readRecordingView } from "@/lib/engine/recording-pause";
import { wrapupDraft } from "@/lib/ai/draft";
import { requestMeta } from "@/lib/admin/access-log";
import { readSupervisionNotice } from "@/lib/engine/supervise";
import { readPowerView } from "@/lib/engine/power";

export const dynamic = "force-dynamic";

/**
 * The busy console's light read. It heartbeats like the offer poll, but lists no offers and so runs none of that poll's side
 * effects (transfer alerting). Asked with `interactionId`, `leg` says whether her join is confirmed: the console says On call
 * only on `joined`. A recording reads "paused" only once the provider's read-back proved it. Reading a ready AI draft is
 * access-logged.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  const interactionId = q.get("interactionId"), wrapup = q.get("wrapup");
  if (!ref.success || (interactionId !== null && !/^int_[A-Za-z0-9]{16}$/.test(interactionId)) || (wrapup !== null && !/^int_[A-Za-z0-9]{16}$/.test(wrapup)))
    return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  await touchAgentSession(session.id);
  const [pending, hold, outbound, leg, consult, recording, draft] = await Promise.all([pendingOffline(user.id), agentHold(session.id), outboundState(session.id),
    interactionId ? agentLeg(session.id, interactionId) : undefined, readConsultView(user.id), readRecordingView(user.id, session.id),
    wrapup ? wrapupDraft(user.id, wrapup, requestMeta(req)) : undefined]);
  const supervision = await readSupervisionNotice(session.id);
  const power = await readPowerView(session.id);
  const fix = outbound ? notPlacedFix(user, outbound) : null;
  return Response.json({ pendingOffline: pending, hold, outbound: outbound ? { ...outbound, to: displayCallerNumber(outbound.to), ...(fix ? { fix } : {}) } : null,
    ...(interactionId ? { leg } : {}), consult, recording, supervision, power, ...(wrapup ? { draft } : {}) },
    { headers: { "cache-control": "no-store" } });
}
