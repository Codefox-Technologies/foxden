import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, enforcementMode } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { libraryState } from "@/lib/storage";

/** Corsac's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Corsac request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return mirrorRouteResponse(request, {
    app: "corsac",
    secret: env().CODEFOX_AUTH_ORIGIN ? env().CODEFOX_AUTH_FEED_SECRET : null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
    // Library holds Corsac's files: Admin's Products page says so on Corsac's row when it does not answer.
    library: libraryState,
  });
}
