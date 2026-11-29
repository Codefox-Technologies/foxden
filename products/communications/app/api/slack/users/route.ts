import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";
import { listSlackMembers } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";

export const dynamic = "force-dynamic";

// The mention picker's other list: the people in the connected workspace, so one person can be notified instead of
// a group or everyone. A person is the mention Slack lets us get right — a group ID that names nothing is accepted
// and notifies nobody (28 October), while a member can be listed and chosen.
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await listSlackMembers(db, directBackend(), actor));
  });
}
