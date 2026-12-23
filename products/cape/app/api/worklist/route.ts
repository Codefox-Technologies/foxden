import { consoleUser } from "@/lib/agent/api";
import { listWorklist, soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const state = new URL(req.url).searchParams.get("state");
  if (state !== null && state !== "done") return Response.json({ code: "invalid_request" }, { status: 400 });
  const tenantId = await soleTenantId();
  const headers = { "cache-control": "no-store" };
  if (!tenantId) return Response.json({ items: [] }, { headers });
  return Response.json(await listWorklist(tenantId, state === "done" ? "done" : "open", 200, user.email ?? null), { headers });
}
