import { destinationPatch, patchDestination, removeDestination } from "@/lib/admin/destinations";
import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";

export const dynamic = "force-dynamic";

async function resolve(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  return { user, tenantId, id };
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const r = await resolve(req, ctx);
  if (r instanceof Response) return r;
  const body = await readBody(req, destinationPatch);
  if (body instanceof Response) return body;
  const destination = await patchDestination({ userId: r.user.id, req }, r.tenantId, r.id, body);
  return destination ? json({ destination }) : json({ code: "not_found" }, 404);
}

/** Removes it from the allowlist (archived: past transfers keep their reference). */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const r = await resolve(req, ctx);
  if (r instanceof Response) return r;
  return await removeDestination({ userId: r.user.id, req }, r.tenantId, r.id) ? json({ ok: true }) : json({ code: "not_found" }, 404);
}
