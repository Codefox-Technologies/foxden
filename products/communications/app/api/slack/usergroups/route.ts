import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";
import { listSlackUserGroups } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";

export const dynamic = "force-dynamic";

// The mention picker's list: the connected workspace's user groups, or missingScope when the optional
// usergroups:read scope was declined at install (the picker then offers @here and a pasted group ID).
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await listSlackUserGroups(db, directBackend(), actor));
  });
}
