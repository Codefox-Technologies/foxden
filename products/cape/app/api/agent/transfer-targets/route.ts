import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { db } from "@/lib/db/client";
import { transferTargets } from "@/lib/engine/transfer";
import { tenantQueues } from "@/lib/engine/queues";
import { tenantDestinations } from "@/lib/engine/external-transfer";
import { displayCallerNumber } from "@/lib/calls/display";

export const dynamic = "force-dynamic";

/**
 * The transfer picker (`03` §1.5): the tenant's agents with their state —
 * available, busy (on a call, connecting, in wrap-up, holding a return
 * reservation, or already a transfer's target) or offline — its queues, and
 * (0018) its allowlisted external destinations — each with its time limit and
 * its number as people read it (stage 1e: the picker shows both).
 * Read-only; the transfer decision re-checks the target (TX-3).
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  if (!ref.success) return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  const [agents, queues, external] = await Promise.all([transferTargets(db, session.tenantId, user.id), tenantQueues(db, session.tenantId),
    tenantDestinations(db, session.tenantId)]);
  return Response.json({ agents: agents.map(a => ({ userId: a.userId, name: a.name, state: a.state })), queues,
    external: external.map(d => ({ ...d, display: displayCallerNumber(d.e164) })) },
    { headers: { "cache-control": "no-store" } });
}
