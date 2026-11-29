import { agentRef, consoleUser, refused } from "@/lib/agent/api";
import { currentAgentSession } from "@/lib/agent/session";
import { dialBasis, dialLine } from "@/lib/engine/outbound";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "@/lib/calls/display";

export const dynamic = "force-dynamic";

/**
 * Stage 3c review I1: what the dial pad needs to pick its default kind of call for the number typed, on the line the
 * dial would use — `recentContact` (they called this client in the last 30 days: "Returning a call" is chosen for
 * her) and `knownCustomer` (a customer record, or a call in within 90 days). No basis: nothing is chosen, and she
 * must say what kind of call it is. And (line by destination) `line`: the line the number would go out on —
 * the one she chose, else by its country and stored price (`dialLine`), with `reason` — so the pad can say it before she
 * presses Call. Read-only; the dial decides again.
 *   GET ?agentSessionId&generation&to&fromNumberId? → { recentContact, knownCustomer, line: { id, label, number, reason } | null }
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const ref = agentRef.safeParse({ agentSessionId: q.get("agentSessionId"), generation: Number(q.get("generation")) });
  const to = q.get("to") ?? "", fromNumberId = q.get("fromNumberId");
  if (!ref.success || !to || to.length > 40 || (fromNumberId && !/^num_[A-Za-z0-9_]{1,40}$/.test(fromNumberId)))
    return Response.json({ code: "invalid_request" }, { status: 400 });
  const session = await currentAgentSession(user.id, ref.data.agentSessionId, ref.data.generation);
  if (!session) return refused(user.id, ref.data, "stale_session");
  const line = await dialLine(db, session.tenantId, fromNumberId, to);
  const basis = line ? await dialBasis({ tenantId: session.tenantId, clientId: line.clientId, to }) : { recentContact: false, knownCustomer: false };
  return Response.json({ ...basis, line: line ? { id: line.id, label: line.label, number: displayCallerNumber(line.e164), reason: line.reason } : null },
    { headers: { "cache-control": "no-store" } });
}
