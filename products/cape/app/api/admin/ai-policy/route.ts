import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { aiPolicyPut, aiPolicyView, putAiPolicy } from "@/lib/ai/policy";

export const dynamic = "force-dynamic";

/**
 * Plan 05 A1: Settings → AI's policy. Admin only.
 *   GET → AiPolicyView (no row: off; the models Codefox Admin uses for Cape and whether it can, Admin's limits, the backup gate)
 *   PUT { transcribe, redact, summarise?, confirmRedactOff? } → AiPolicyView | 409 { code, detail? } (a refusal, worded)
 * Only Cape's own switches: the models, keys, prices and limits are Codefox Admin's.
 * A save writes `admin.ai_policy.update` to the access log in its own transaction.
 */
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
