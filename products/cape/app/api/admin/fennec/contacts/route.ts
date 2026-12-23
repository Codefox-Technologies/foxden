import { json, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { fennecView } from "@/lib/fennec/admin";
import { offerSavedPeople } from "@/lib/fennec/offer-contacts";

export const dynamic = "force-dynamic";

/** A 502 carries what went before it stopped. */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const result = await offerSavedPeople(tenantId, { userId: user.id, email: user.email, meta: requestMeta(req) });
  if (!result.ok) return json({ code: result.code, message: result.message, added: result.added, known: result.known }, result.status);
  return json({ added: result.added, known: result.known, left: result.left, view: await fennecView(tenantId) });
}
