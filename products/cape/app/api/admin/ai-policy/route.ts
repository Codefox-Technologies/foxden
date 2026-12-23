import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { aiPolicyPut, aiPolicyView, putAiPolicy } from "@/lib/ai/policy";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await aiPolicyView(env(), tenantId));
}

export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, aiPolicyPut);
  if (body instanceof Response) return body;
  const result = await putAiPolicy({ userId: user.id, req }, env(), tenantId, body);
  return result.status === "ok" ? json(result.view) : json({ code: result.code, ...(result.detail ? { detail: result.detail } : {}) }, 409);
}
