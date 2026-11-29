import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession, offeredOrOwnCall } from "@/lib/agent/session";
import { logAccess } from "@/lib/admin/access-log";
import { callerHistory } from "@/lib/calls/caller-history";
import { db } from "@/lib/db/client";
import { reportingZone } from "@/lib/reports/reporting-zone";

export const dynamic = "force-dynamic";

/**
 * Plan 02 P1: the caller's history for the offer card and the in-call panel —
 * the last five contacts, while the call is offered to this console's user or
 * they are on it. The console reads it once per offer, never on the offer poll.
 */
export async function GET(req: Request, ctx: { params: Promise<{ interactionId: string }> }) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const { interactionId } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  if (!ref.success || !/^int_[A-Za-z0-9]{16}$/.test(interactionId)) return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  // Not offered to you and not found look the same: no probing for other people's callers.
  // The tape's 90 days, and the centre's zone so "Last: Tue 14:02 SAST" is the centre's clock wherever the browser is.
  const history = await offeredOrOwnCall(session.tenantId, user.id, interactionId) ? await callerHistory(user, interactionId, { limit: 5, tapeDays: 90 }) : null;
  if (!history) return Response.json({ code: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  await logAccess(db, { userId: user.id, action: "caller.history", subject: `call:${interactionId}`, req, detail: { surface: "offer" } });
  return Response.json({ ...history, zone: await reportingZone() }, { headers: { "cache-control": "no-store" } });
}
