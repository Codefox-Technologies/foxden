import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { listDetail } from "@/lib/lists/admin";

export const dynamic = "force-dynamic";

/** `GET /api/admin/lists/[id]` (plan 03 P6) → { list: ListDetail } — its header and first rows (names and numbers), so the read is logged. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const list = await listDetail(tenantId, id);
  if (!list) return json({ code: "not_found" }, 404);
  if (list.sample?.length) await logAccess(db, { userId: user.id, action: "admin.list.view", subject: `list:${id}`, req });
  return json({ list });
}
