import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { dialBasis, dialLine } from "@/lib/engine/outbound";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "@/lib/calls/display";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

/**
 * With `clientId`, only that client's numbers; with none of those, `line` is null and nothing is called. Read-only;
 * the dial decides again.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const named = q.has("agentSessionId");
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  const to = q.get("to") ?? "", fromNumberId = q.get("fromNumberId"), clientId = q.get("clientId");
  if ((named && !ref.success) || !to || to.length > 40 || (fromNumberId && !/^num_[A-Za-z0-9_]{1,40}$/.test(fromNumberId))
    || (clientId && !/^[A-Za-z0-9_]{1,64}$/.test(clientId)))
    return Response.json({ code: "invalid_request" }, { status: 400 });
  let tenantId: string | null;
  if (named && ref.success) {
    const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
    if (!session) return refused(user.id, ref.data, "stale_session");
    tenantId = session.tenantId;
  } else tenantId = await soleTenantId();
  if (!tenantId) return Response.json({ code: "no_tenant" }, { status: 409, headers: { "cache-control": "no-store" } });
  const line = await dialLine(db, tenantId, fromNumberId, to, clientId);
  const basis = line ? await dialBasis({ tenantId, clientId: line.clientId, to }) : { recentContact: false, knownCustomer: false };
  return Response.json({ ...basis, line: line ? { id: line.id, label: line.label, number: displayCallerNumber(line.e164), reason: line.reason } : null },
    { headers: { "cache-control": "no-store" } });
}
