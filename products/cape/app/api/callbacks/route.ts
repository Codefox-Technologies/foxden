import { consoleUser } from "@/lib/agent/api";
import { listCallbacks } from "@/lib/callbacks/query";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

/**
 * `GET /api/callbacks` (plan 03 P5): the callbacks offered to the signed-in agent — her own personal ones and every
 * team one, open (pending, due, or being called) — and how many are due. Polled with the worklist.
 *   200 { callbacks: CallbackRow[], dueCount }
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const tenantId = await soleTenantId();
  const headers = { "cache-control": "no-store" };
  if (!tenantId) return Response.json({ callbacks: [], dueCount: 0 }, { headers });
  return Response.json(await listCallbacks(tenantId, { userId: user.id, scope: "mine" }), { headers });
}
