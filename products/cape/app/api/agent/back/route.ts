import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { agentBack } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1: the agent's one key, "I'm back", out of Away (missed calls) — an engine decision. */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const ref = await readJson(req, agentRef);
  if (ref instanceof Response) return ref;
  let result;
  try { result = await agentBack({ userId: user.id, ...ref }); }
  catch (error) { return unavailable(error); }
  if (result.status === "refused") return refused(user.id, ref, result.reason);
  return Response.json(result, { headers: { "cache-control": "no-store" } });
}
