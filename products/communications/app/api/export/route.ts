import { getDatabase } from "@/lib/db/client";
import { exportDataRecorded } from "@/lib/domain/export";
import { AppError } from "@/lib/errors";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    if (actor.role !== "admin") throw new AppError("forbidden", 403, "Only active managers can export instance data.");
    // One row per export for Admin's Activity log (`exportDataRecorded`); the MCP summary builds the same bundle but hands none of it out.
    return dataResponse(await exportDataRecorded(db, actor));
  });
}
