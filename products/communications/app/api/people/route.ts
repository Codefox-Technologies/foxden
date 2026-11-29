import { getDatabase } from "@/lib/db/client";
import { getPeopleOverview } from "@/lib/domain/people";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    return dataResponse(await getPeopleOverview(db, await requireStaff(request, db)));
  });
}
