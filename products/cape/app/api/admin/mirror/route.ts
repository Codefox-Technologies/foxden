import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { envManagesTelnyx, readProviderRow } from "@/lib/config/provider";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/** Cape's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Cape request's path. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A Telnyx account saved in Settings › Provider lives in the database, where the shared env check cannot see it. */
async function savedAccount(): Promise<Record<string, string>> {
  if (env().CAPE_VOICE_DRIVER !== "telnyx" || envManagesTelnyx(env())) return {};
  const row = await readProviderRow().catch(() => null);
  return row?.texmlAppId && row.connectionId ? { CAPE_PROVIDER_ACCOUNT: "saved" } : {};
}

export async function GET(request: Request): Promise<Response> {
  const saved = await savedAccount();
  return mirrorRouteResponse(request, {
    app: "cape",
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role, teamLead: users.teamLead }).from(users),
    // A member who is a team lead is the console's `lead`, so the two can agree about them.
    roleFor: (user) => (user.role === "member" && user.teamLead ? "lead" : user.role),
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    env: { ...process.env, ...saved },
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  });
}
