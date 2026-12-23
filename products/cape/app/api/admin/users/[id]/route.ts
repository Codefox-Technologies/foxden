import { peopleDoorRefusal } from "@/lib/admin/people-from-admin";
import { invalid, json, PATH_ID, readBody, requireRole } from "@/lib/admin/http";
import { patchUser, userPatch } from "@/lib/admin/users";
import { endDeactivatedSessions } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const managed = peopleDoorRefusal();
  if (managed) return managed;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const body = await readBody(req, userPatch);
  if (body instanceof Response) return body;
  const result = await patchUser({ userId: user.id, req }, id, body);
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  if (result.status === "last_admin") return json({ code: "last_admin" }, 409);
  if (result.status === "agent_member_only") return json({ code: "agent_member_only" }, 409);
  if (!result.user.active) {
    // Their sign-in sessions are already gone; the console session is the engine's to end. Asked on every PATCH that
    // leaves the account off, so repeating the request retries it. If the worker cannot be reached the account is still
    // off: joins refuse a deactivated owner, and the worker's sweep ends the session when the engine is back.
    try { await endDeactivatedSessions({ userId: id, byUserId: user.id }); }
    catch { console.warn("[admin] deactivated user's console session not ended: engine unavailable"); }
  } else if (body.role !== undefined) {
    // A lead demoted stops monitoring in this request, as a deactivated one does (the engine ends any supervision of a
    // user who can no longer lead). Unreachable engine: the sweep ends it when it is back.
    try { await endDeactivatedSessions({ userId: id, byUserId: user.id }); }
    catch { console.warn("[admin] demoted lead's monitoring not ended: engine unavailable"); }
  }
  return json({ user: result.user });
}
