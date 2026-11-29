import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/** Library's row in Foxden Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Library request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return mirrorRouteResponse(request, {
    app: "library",
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => getDb().select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  });
}
