import { dayPost, setDay } from "@/lib/admin/hours";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";

export const dynamic = "force-dynamic";

/**
 * A dated open/closed day with a reason; one per date, so a second POST for the date replaces it. Refused
 * (`hours_not_set`, 409) until the weekly hours are saved: an override changes a schedule, and there is none yet.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, dayPost);
  if (body instanceof Response) return body;
  const day = await setDay({ userId: user.id, req }, tenantId, body);
  return day ? json({ day }) : json({ code: "hours_not_set" }, 409);
}
