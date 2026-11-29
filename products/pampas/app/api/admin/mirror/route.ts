import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { env, peopleManagedBy } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/** Pampas's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Pampas request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return mirrorRouteResponse(request, {
    app: "pampas",
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: peopleManagedBy(),
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  });
}
