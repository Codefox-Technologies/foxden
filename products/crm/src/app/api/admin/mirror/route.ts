import { STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { env, features, peopleManagedBy } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { accessCursor, enforcementMode } from "@/modules/access/feed";
import { getSettings } from "@/modules/settings/registry";

/** Fennec's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Fennec request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return mirrorRouteResponse(request, {
    app: "fennec",
    secret: features.accessFeed() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role, seesTeam: users.seesTeam }).from(users),
    // A member who sees the team is the console's `manager`, so the two can agree about them.
    roleFor: (user) => (user.role === "member" && user.seesTeam ? "manager" : user.role),
    peopleManagedBy: peopleManagedBy(),
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
    // Admin's "Signatures from a deal" step: Corsac templates chosen for the deal agreements.
    extraLinks: async () => [{ id: STEP_FACTS.fennecPaperTemplates, ready: (await getSettings(db)).paperTemplates.length > 0 }],
  });
}
