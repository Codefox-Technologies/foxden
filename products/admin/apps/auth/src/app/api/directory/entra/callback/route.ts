import { entraDirectoryConfig } from "@/config/env";
import { db } from "@/db/client";
import { finishConnect } from "@/lib/directory-routes";
import { completeEntraConnect } from "@/modules/directory/connect";
import { connectEntra } from "@/modules/directory/service";

/** Microsoft's admin-consent redirect: record the tenant, run the first sync. */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return finishConnect(request, (input) =>
    completeEntraConnect({ ...input, config: entraDirectoryConfig() }, (orgId, tenantId, actorIdentityId) =>
      connectEntra(db, { orgId, tenantId, actorIdentityId }),
    ),
  );
}
