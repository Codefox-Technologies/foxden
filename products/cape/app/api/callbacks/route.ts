import { consoleUser } from "@/lib/agent/api";
import { listCallbacks } from "@/lib/callbacks/query";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

/** Her own personal callbacks and every team one. `dueCount` is the open ones' even with `?state=done`. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const state = new URL(req.url).searchParams.get("state");
  if (state !== null && state !== "done") return Response.json({ code: "invalid_request" }, { status: 400 });
  const tenantId = await soleTenantId();
  const headers = { "cache-control": "no-store" };
  if (!tenantId) return Response.json({ callbacks: [], dueCount: 0 }, { headers });
  return Response.json(await listCallbacks(tenantId, { userId: user.id, scope: "mine", done: state === "done" }), { headers });
}
