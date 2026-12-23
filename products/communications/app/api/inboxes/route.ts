import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { createInboxChannel } from "@/lib/domain/inboxes";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { inboxCreateInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const input = inboxCreateInputSchema.parse(await readJson(request));
    return dataResponse(await createInboxChannel(db, actor, input), { status: 201 });
  });
}
