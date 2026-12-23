import { getDatabase } from "@/lib/db/client";
import { listChannels } from "@/lib/domain/channels";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    return dataResponse(await listChannels(db, await requireStaff(request, db)));
  });
}
