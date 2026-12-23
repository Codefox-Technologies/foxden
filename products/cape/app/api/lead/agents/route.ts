import { json, requireRole } from "@/lib/admin/http";
import { listAgents } from "@/lib/lead/agents";
import { supervisionBoard } from "@/lib/engine/supervise";
import { superviseAvailability } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** What each mode can do on this line is the engine's answer: only it knows the harness's test seam. */
export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  const agents = await listAgents();
  const calls = agents.filter(a => a.state === "on-call" && a.interactionId).map(a => a.interactionId!);
  const board = await supervisionBoard(user.id, calls, (await superviseAvailability()) ?? undefined);
  return json({ agents: agents.map(a => {
    const on = a.state === "on-call" && a.interactionId ? board.byCall.get(a.interactionId) : undefined;
    return { ...a, supervision: on?.supervision ?? null, parties: on ? on.parties : null };
  }), supervise: board.supervise, leadBusy: board.leadBusy });
}
