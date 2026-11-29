import { requireSameOrigin } from "@/lib/auth/request";
import { setUserStatus } from "@/lib/auth/service";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { staffPathSchema, staffStatusInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const { id } = staffPathSchema.parse(await context.params);
    const { active } = staffStatusInputSchema.parse(await readJson(request));
    return dataResponse(await setUserStatus(db, actor, id, active));
  });
}
