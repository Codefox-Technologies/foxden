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
 * The busy console's light read (on a call, in wrap-up, reconnecting): is a
 * lead's forced offline queued on this session? It heartbeats like the offer
 * poll, but lists no offers and so runs none of that poll's side effects
 * (transfer alerting). A session no longer current is refused as everywhere
 * else: `forced_offline` with who and why, or `stale_session`. On a call it
 * also carries the agent's hold (`agentHold`): whether the provider has
 * confirmed it, and the seconds left before the 1-hour cap. Asked with `interactionId` (the console while it
 * connects, once her browser leg has answered), it also carries `leg`: whether her join on that call is confirmed
 * (`agentLeg`) — the console says On call only on `joined` (orchestrator ruling). Stage 5c: and `consult`,
 * the consult or three-way this user is in, or one that ended in the last minute (`readConsultView`). Stage 5d: and
 * `recording`, the call's recording pause as this agent sees it (`readRecordingView`): whether Pause recording works here,
 * and the open pause — "paused" only once the provider's read-back proved it. Plan 05 A3: asked with `wrapup` (the
 * console in wrap-up), it also carries `draft`, that call's AI draft (`wrapupDraft`) — read here, never on a poll of its own;
 * a ready one is access-logged (`call.ai_draft_view`). Plan 07 P3: and `power`, her power run (`readPowerView`), or null.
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
  // Stage 5e (D3): a lead monitoring her call — the one notice she must see now, its first delivery stamped as told.
  const supervision = await readSupervisionNotice(session.id);
  // Plan 07 P3: her power run — running, paused with its reason, or stopped in the last minute.
  const power = await readPowerView(session.id);
  // Plan 03 P1: this session's outbound call — calling, ringing, connected, or ended with its result.
  // Stage 5c: the consult this user is in (`readConsultView`) — the console's consult band reads it here, never on a new poll.
  // A call the phone provider refused for its country carries, for an admin, Twilio's fix (`notPlacedFix`).
  const fix = outbound ? notPlacedFix(user, outbound) : null;
  return Response.json({ pendingOffline: pending, hold, outbound: outbound ? { ...outbound, to: displayCallerNumber(outbound.to), ...(fix ? { fix } : {}) } : null,
    ...(interactionId ? { leg } : {}), consult, recording, supervision, power, ...(wrapup ? { draft } : {}) },
    { headers: { "cache-control": "no-store" } });
}
