import { getDatabase } from "@/lib/db/client";
import { getCulpeoOverview, overviewInputSchema } from "@/lib/domain/overview";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await getCulpeoOverview(db, actor, overviewInputSchema.parse(searchParams(request))));
  });
}
