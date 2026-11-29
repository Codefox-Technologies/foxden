import { mirrorRouteResponse } from "@codefox/shared/contracts/mirror.ts";
import { accessCursor, enforcementMode } from "@/lib/access";
import { adminFeed } from "@/lib/admin-feed";
import { getDb } from "@/lib/db";
import { externalDirectory } from "@/lib/directory";
import { peopleManagedBy } from "@/lib/people-from-admin";

/**
 * Arctic's row in Codefox Admin's Suite panel (`@codefox/shared/contracts/mirror.ts`). Not on any Arctic request's
 * path. `users` is `null` under the in-memory fallback (`ALLOW_MEMORY_DB=1`): "unknown", never "lost everyone".
 * Roles are coerced to the two words Arctic enforces, as `lib/members.ts` does.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return mirrorRouteResponse(request, {
    app: "recall",
    secret: adminFeed()?.secret ?? null,
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: async () => {
      const db = getDb();
      return db ? await db<{ id: string; role: string }[]>`select id, role from users` : null;
    },
    roleFor: (user) => (user.role === "admin" ? "admin" : "member"),
    peopleManagedBy: peopleManagedBy(),
    // Paired with Admin, who is in comes from Admin's directory and only levels stay here.
    ...(externalDirectory() ? { membershipManagedBy: "admin" as const } : {}),
    env: process.env,
    feedSecret: adminFeed()?.secret,
  });
}
