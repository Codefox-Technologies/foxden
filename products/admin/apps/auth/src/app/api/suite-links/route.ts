import { and, eq, isNull } from "drizzle-orm";
import { suiteLinksResponse } from "@codefox/shared/apps/links-route.ts";
import { db } from "@/db/client";
import { appGrants } from "@/db/schema";
import { getCurrentIdentity } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * The rail's app switcher. Somebody this cannot resolve gets every row: the list is for showing, never for
 * deciding.
 */
export async function GET() {
  const identity = await getCurrentIdentity().catch(() => null);
  const rows = identity
    ? await db
        .select({ app: appGrants.app, role: appGrants.role })
        .from(appGrants)
        .where(and(eq(appGrants.identityId, identity.identityId), isNull(appGrants.revokedAt)))
        .catch(() => null)
    : null;
  const owner = rows?.some((row) => row.app === "management" && row.role === "owner") ?? false;
  return suiteLinksResponse("management", process.env, rows && !owner ? rows.map((row) => row.app) : null);
}
