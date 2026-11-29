import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";
import { parseSlackConnectionInput, slackRevisionInputSchema } from "@/lib/http/slack";
import { connectSlack, disconnectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";

export const dynamic = "force-dynamic";

// The instance's Slack app: its state and checklist, connecting or replacing credentials (checked
// with Slack before they are stored), and disconnecting. Administrators only; secrets are never returned.
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await getSlackConnection(db, actor));
  });
}

export async function PUT(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const input = parseSlackConnectionInput(await readJson(request));
    return dataResponse(await connectSlack(db, directBackend(), actor, input));
  });
}

export async function DELETE(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const input = slackRevisionInputSchema.parse(await readJson(request));
    return dataResponse(await disconnectSlack(db, actor, input.expectedRevision, "settings"));
  });
}
