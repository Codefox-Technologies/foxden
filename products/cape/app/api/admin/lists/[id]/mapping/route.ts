import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { mapList, mappingPut } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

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
