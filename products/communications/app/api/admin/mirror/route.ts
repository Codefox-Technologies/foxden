import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { centralStaffGovernance } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/** Culpeo's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Culpeo request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return mirrorRouteResponse(request, {
    app: "communications",
    // The secret alone authenticates the probe; the pairing (origin too) is what makes a reader worth reporting.
    secret: process.env.CODEFOX_AUTH_FEED_SECRET,
    cursor: () => (accessFeedConfigured() ? accessCursor() : null),
    enforcement: () => (accessFeedConfigured() ? enforcementMode() : null),
    users: () => getDatabase().select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: centralStaffGovernance() ? "admin" : "culpeo",
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  });
}
