import { createSuiteUserAuth } from "@codefox/shared/mcp/suite-token.ts";
import { loadActor, type Actor } from "@/lib/access/actor";
import { admittedByFeed } from "@/lib/access/feed";
import { codefoxAuthConfig } from "@/lib/config/env";
import { withReadSnapshot } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

export const suiteAuth = createSuiteUserAuth<Actor, Actor | null>({
  appId: "sechura",
  issuer: () => codefoxAuthConfig()?.issuer,
  async findActiveUser(id) {
    if (!isUuid(id)) return null;
    const actor = await withReadSnapshot((tx) =>
      loadActor(tx, id, { channel: "suite", recentAuth: false, credentialId: null, scope: "readwrite" }).catch(() => null));
    const p = actor?.principal;
    if (!p || p.deactivatedAt || !["member", "guest", "agent"].includes(p.kind)) return null;
    return (await admittedByFeed(id, p.kind)) ? actor : null;
  },
  // A new restriction in the signed token takes effect even before the next feed poll.
  toActor: (actor, claims) => claims.app_role === "guest" && actor.principal.kind !== "guest" ? null : actor,
  onRefuse: (code) => console.warn(`[mcp] suite token refused: ${code}`),
});
