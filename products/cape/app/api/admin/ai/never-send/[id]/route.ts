import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { removeNeverSend } from "@/lib/ai/policy";

export const dynamic = "force-dynamic";

/** Plan 05 A1: take a number off the never-send list. Admin only. → { ok: true } | 404 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await params;
  if (!PATH_ID.test(id) || !await removeNeverSend({ userId: user.id, req }, tenantId, id)) return json({ code: "not_found" }, 404);
  return json({ ok: true });
}
