import { json, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { accountSetupApi, checkResources, setupUnsupported } from "@/lib/provider";
import { readProfileBounds } from "@/lib/outbound/provider-profile";

export const dynamic = "force-dynamic";

/** Stage 6 B4: each resource Cape needs on the account — as Cape needs it, drifted, missing, or not Cape's — read only. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const account = await accountSetupApi(e);
  if ("refused" in account) return account.refused;
  const resources = await checkResources(account.api, { baseUrl: e.BASE_URL, orgName: e.ORG_NAME, appId: account.appId, connectionId: account.connectionId,
    bounds: await readProfileBounds(db) });
  // Creating saves the new id as the account's, which only the saved account can take.
  return json({ source: account.source, resources: account.source === "env" ? resources.map(r => ({ ...r, canCreate: false })) : resources });
}
