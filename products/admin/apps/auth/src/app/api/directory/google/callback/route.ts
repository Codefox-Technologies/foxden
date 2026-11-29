import { googleDirectoryConfig } from "@/config/env";
import { db } from "@/db/client";
import { finishConnect } from "@/lib/directory-routes";
import { completeGoogleConnect } from "@/modules/directory/connect";
import { connectGoogle } from "@/modules/directory/service";

/** Google's consent redirect: seal the refresh token, run the first sync. */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return finishConnect(request, (input) =>
    completeGoogleConnect(
      { ...input, configured: googleDirectoryConfig() !== null },
      (orgId, code, actorIdentityId) => connectGoogle(db, { orgId, code, actorIdentityId }),
    ),
  );
}
