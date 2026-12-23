import { invalid, json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { createOutcomeSet, listOutcomeSets } from "@/lib/campaigns/outcome-sets";
import { outcomeSetPost } from "@/lib/campaigns/validate";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ sets: await listOutcomeSets(tenantId) });
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, outcomeSetPost);
  if (body instanceof Response) return body;
  const r = await createOutcomeSet({ userId: user.id, meta: requestMeta(req) }, tenantId, body);
  if (r.status === "ok") return json({ set: r.set }, 201);
  if (r.status === "invalid") return invalid(r.issues);
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code }, 409);
}
