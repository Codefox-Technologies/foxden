import { getDatabase } from "@/lib/db/client";
import { listTags } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, tagListInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/** The tags in use on conversations the operator can see, for the inbox's suggestions and its Tag filter. */
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await listTags(db, actor, tagListInputSchema.parse(searchParams(request))));
  });
}
