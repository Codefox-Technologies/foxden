import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { archiveList } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

/** `POST /api/admin/lists/[id]/archive` (plan 03 P6): never dialable again; its open leads close. 200 { list } · 404 · 409 { code: "processing" | "archived" } */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const r = await archiveList({ userId: user.id, meta: requestMeta(req) }, tenantId, id);
  if (r.status === "ok") return json({ list: r.list });
  return r.status === "not_found" ? json({ code: "not_found" }, 404) : json({ code: r.code }, 409);
}
