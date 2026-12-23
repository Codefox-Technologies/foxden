import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { routeUser } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const adminsOnly = () => Response.json({ error: "forbidden", message: "Only a manager can update this install." }, { status: 403 });

/**
 * An organisation admin only, since this drives the install's own upgrade, and an Update from another
 * origin is refused before anything else.
 */
async function manager(action: "read" | "apply", request?: Request): Promise<Response | null> {
  if (action === "apply" && request && !isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  if (user.role !== "admin") return adminsOnly();
  return null;
}

export const { GET, POST } = updatesRoute({ updater: UPDATER, guard: manager, headers: { read: NO_STORE, apply: NO_STORE } });
