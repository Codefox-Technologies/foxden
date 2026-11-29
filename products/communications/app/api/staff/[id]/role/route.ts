import { requireSameOrigin } from "@/lib/auth/request";
import { setUserRole } from "@/lib/auth/service";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { staffPathSchema, staffRoleInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

// Its own route rather than a `role` field on `PATCH /api/staff/:id`: that body is `{ active }` and one carrying
// both would be two changes under one audit row. The administrator check, the lock and the last-administrator
// invariant all live in `setUserRole`, which `set_staff_role` calls too — the route adds the origin and guard
// checks every staff mutation here makes, and nothing else.
export async function PATCH(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const { id } = staffPathSchema.parse(await context.params);
    const { role } = staffRoleInputSchema.parse(await readJson(request));
    return dataResponse(await setUserRole(db, actor, id, role));
  });
}
