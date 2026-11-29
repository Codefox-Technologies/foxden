import { peopleDoorRefusal } from "@/lib/admin/people-from-admin";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { invitePost, inviteUser } from "@/lib/admin/users";

export const dynamic = "force-dynamic";

/** The invite URL is returned once and stored only as a hash; M1 sends no email. */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  // PEOPLE_MANAGED_BY=admin: Codefox Admin manages people, so this door refuses, naming where to go.
  const managed = peopleDoorRefusal();
  if (managed) return managed;
  const body = await readBody(req, invitePost);
  if (body instanceof Response) return body;
  const result = await inviteUser({ userId: user.id, req }, body);
  if (result.status === "exists") return json({ code: "exists" }, 409);
  return json({ user: result.user, inviteUrl: result.inviteUrl });
}
