import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { serverSetupUrl } from "@/lib/in-admin";
import { UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";

async function manager(action: "read" | "apply", request?: Request) {
  if (action === "apply" && (!request || !isSameOrigin(request))) return new Response(null, { status: 403 });
  const actor = await currentActor();
  if (!actor) return new Response(null, { status: 401 });
  if (actor.channel !== "ui" || actor.principal.kind !== "member" || actor.principal.role !== "admin")
    return new Response(null, { status: 403 });
  if (serverSetupUrl()) return new Response(null, { status: 404 });
  return null;
}

const noStore = { "cache-control": "no-store" };
export const { GET, POST } = updatesRoute({ updater: UPDATER, guard: manager, headers: { read: noStore, apply: noStore } });
