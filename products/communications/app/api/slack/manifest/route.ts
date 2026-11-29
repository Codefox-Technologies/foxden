import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";
import { slackManifestQuerySchema } from "@/lib/http/slack";
import { slackManifestFor } from "@/lib/slack/connection";

export const dynamic = "force-dynamic";

// The generated manifest and Slack's create link for it, built for this instance's own origin (spec §8).
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await slackManifestFor(db, actor, slackManifestQuerySchema.parse(searchParams(request))));
  });
}
