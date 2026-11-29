import { HOURS_WORDS, hoursPut, knownHolidaySet, putHours, readHours } from "@/lib/admin/hours";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await readHours(tenantId));
}

export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, hoursPut);
  if (body instanceof Response) return body;
  // 0080: a set is one `public_holidays` holds — a set with no dates would close the line on none and say otherwise.
  if (!(await knownHolidaySet(body.holidaySet)))
    return json({ code: "invalid_request", issues: [{ path: "holidaySet", message: HOURS_WORDS.holidaySet }] }, 400);
  return json(await putHours({ userId: user.id, req }, tenantId, body));
}
