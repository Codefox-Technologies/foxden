import { consoleUser } from "@/lib/agent/api";
import { listWorklist, soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

/**
 * `GET /api/worklist[?state=done]` (`03` §1.7): every signed-in member sees the
 * tenant's missed calls and voicemails. Open and claimed first, newest first;
 * `?state=done` lists the finished ones.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const state = new URL(req.url).searchParams.get("state");
  if (state !== null && state !== "done") return Response.json({ code: "invalid_request" }, { status: 400 });
  const tenantId = await soleTenantId();
  const headers = { "cache-control": "no-store" };
  if (!tenantId) return Response.json({ items: [] }, { headers });
  return Response.json(await listWorklist(tenantId, state === "done" ? "done" : "open"), { headers });
}
