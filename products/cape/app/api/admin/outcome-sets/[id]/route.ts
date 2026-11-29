import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { outcomeSetDetail, updateOutcomeSet } from "@/lib/campaigns/outcome-sets";
import { outcomeSetPatch } from "@/lib/campaigns/validate";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P7: one outcome set. Admin only.
 *   GET   → { set: OutcomeSetDetail } (its current definition, every version, the campaigns that use it) · 404
 *   PATCH `OutcomeSetPatch` → { set } — the next version · 400 { issues } (a campaign's rules would name an outcome it lost)
 *         · 404 · 409 { code: "builtin" | "stale_version" | "in_use" | "archived" | "name_taken" }. Access-logged.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  const set = PATH_ID.test(id) ? await outcomeSetDetail(db, tenantId, id) : null;
  return set ? json({ set }) : json({ code: "not_found" }, 404);
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const body = await readBody(req, outcomeSetPatch);
  if (body instanceof Response) return body;
  const r = await updateOutcomeSet({ userId: user.id, meta: requestMeta(req) }, tenantId, id, body);
  if (r.status === "ok") return json({ set: r.set });
  if (r.status === "invalid") return invalid(r.issues);
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code }, 409);
}
