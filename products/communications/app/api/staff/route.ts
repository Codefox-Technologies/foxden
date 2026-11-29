import { requireSameOrigin } from "@/lib/auth/request";
import { listStaff, provisionUser } from "@/lib/auth/service";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { staffCreateInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db);
    return dataResponse(await listStaff(db, actor));
  });
}

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    await requireStaffAdmin(request, db, true);
    const input = staffCreateInputSchema.parse(await readJson(request));
    return dataResponse(await provisionUser(db, input));
  });
}
