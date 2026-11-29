import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { createInboxChannel } from "@/lib/domain/inboxes";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { inboxCreateInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/**
 * Create a chat channel. Until this existed an inbox could only be made with `scripts/create-inbox.ts`, so an
 * operator who wanted a second address had to reach the server — which is not a thing a self-hoster running
 * `foxden` should have to do.
 *
 * There is no GET: the inboxes an operator may see, with their addresses, already travel on `GET /api/workspace`,
 * which every screen fetches. A second list would be a second visibility rule to keep in step.
 */
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const input = inboxCreateInputSchema.parse(await readJson(request));
    return dataResponse(await createInboxChannel(db, actor, input), { status: 201 });
  });
}
