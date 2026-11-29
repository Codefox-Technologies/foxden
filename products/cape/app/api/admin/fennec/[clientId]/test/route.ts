import { invalid, json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { runTest } from "@/lib/fennec/admin";

export const dynamic = "force-dynamic";

/** Plan 06 P1: Test connection — a signed lookup of a number nobody has. POST → { ok, detail }. Logged `admin.fennec.test`. */
export async function POST(req: Request, ctx: { params: Promise<{ clientId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { clientId } = await ctx.params;
  if (!PATH_ID.test(clientId)) return invalid([{ path: "clientId", message: "invalid_id" }]);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const result = await runTest({ userId: user.id, req }, tenantId, clientId);
  return result ? json(result) : json({ code: "not_found" }, 404);
}
