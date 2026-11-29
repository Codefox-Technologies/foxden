import { deleteDay } from "@/lib/admin/hours";
import { invalid, json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";

export const dynamic = "force-dynamic";

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  return (await deleteDay({ userId: user.id, req }, tenantId, id)) ? json({ ok: true }) : json({ code: "not_found" }, 404);
}
