import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { mapList, mappingPut } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

/**
 * `PUT /api/admin/lists/[id]/mapping` (plan 03 P6): `MappingPut` — once, while the list is `mapping`; it is then
 * `queued` for the worker. Access-logged with the kind of call, its basis and whether customers are recorded.
 *   200 { list } · 400 { code: "invalid_request", issues } · 404 · 409 { code: "not_mapping" | "own_b2b_unavailable" | "no_line" }
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const body = await readBody(req, mappingPut);
  if (body instanceof Response) return body;
  const r = await mapList({ userId: user.id, meta: requestMeta(req) }, tenantId, id, body);
  if (r.status === "ok") return json({ list: r.list });
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  if (r.status === "invalid") return invalid(r.issues);
  return json({ code: r.code }, 409);
}
