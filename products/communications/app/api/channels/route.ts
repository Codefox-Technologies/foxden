import { getDatabase } from "@/lib/db/client";
import { listChannels } from "@/lib/domain/channels";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

/**
 * The Channels screen's read: every visible inbox with each medium it is reachable by, the agent answering it and
 * its open queue, plus any WhatsApp number or Slack workspace that is connected but routes to no inbox. Staff, like
 * `GET /api/workspace`: a member reads it for the inboxes they were granted. No credential is in it.
 */
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    return dataResponse(await listChannels(db, await requireStaff(request, db)));
  });
}
