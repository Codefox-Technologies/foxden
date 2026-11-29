import { invalid, json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { fennecView, resend } from "@/lib/fennec/admin";

export const dynamic = "force-dynamic";

/**
 * Plan 06 P1: Send again — a dead delivery goes again with fresh attempts. POST → FennecView | 404 | 409 { code:
 * "not_dead" | "gone" } (gone: Cape deleted the call's data since). Logged `admin.fennec.resend`.
 */
export async function POST(req: Request, ctx: { params: Promise<{ deliveryId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { deliveryId } = await ctx.params;
  if (!PATH_ID.test(deliveryId)) return invalid([{ path: "deliveryId", message: "invalid_id" }]);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const r = await resend({ userId: user.id, req }, tenantId, deliveryId);
  if (r === "not_found") return json({ code: "not_found" }, 404);
  if (r !== "queued") return json({ code: r }, 409);
  return json(await fennecView(tenantId));
}
