import { peopleDoorRefusal } from "@/lib/admin/people-from-admin";
import { invalid, json, PATH_ID, requireRole } from "@/lib/admin/http";
import { reissueInvite } from "@/lib/admin/users";

export const dynamic = "force-dynamic";

/**
 * A new one-time link for an invitation nobody has accepted (`reissueInvite`): returned once, stored only as a hash,
 * every earlier link of theirs closed. 409 `not_invited` for an account already in use or deactivated.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  // PEOPLE_MANAGED_BY=admin: Codefox Admin manages people, so this door refuses, naming where to go.
  const managed = peopleDoorRefusal();
  if (managed) return managed;
  const { id } = await params;
  if (!PATH_ID.test(id)) return invalid([{ path: "id", message: "invalid_id" }]);
  const result = await reissueInvite({ userId: user.id, req }, id);
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  if (result.status === "not_invited") return json({ code: "not_invited" }, 409);
  return json({ user: result.user, inviteUrl: result.inviteUrl });
}
