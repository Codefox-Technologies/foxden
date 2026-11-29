import { eq } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { MCP_SERVERS } from "@codefox/shared/mcp/connect.ts";
import type { DbOrTx } from "@/db/client";
import { appIdentities } from "@/db/schema";
import { grantsForIdentity } from "@/modules/grants/service";
import type { Skipped, Upstream } from "./gateway";
import { prefixFor } from "./names";

/**
 * Which products this person's gateway connection reaches, decided per
 * request from the database — never cached, so a grant revoked in the console
 * leaves the connection on the next call.
 *
 * A product is reachable when all three hold: a live grant for it, an
 * `app_identities` link (the product's own user id — the per-call token carries
 * it as `app_user_id`, and every product resolves the caller by it, never by
 * email), and an origin this deployment knows (`originFor`: the product's own
 * `*_ORIGIN`, else `CODEFOX_APEX`). Paths are `MCP_SERVERS`', never typed here.
 * A product with neither a grant nor an origin is not installed here and is not
 * skipped, only absent: `foxden_status` names what this Foxden has.
 * Admin is not in this list: its tools run in-process.
 */
export function planReach(input: {
  grants: ReadonlyArray<{ app: AppId; role?: string }>;
  linkedApps: ReadonlySet<AppId>;
  origin: (app: AppId) => string | null;
}): { upstreams: Upstream[]; skipped: Skipped[] } {
  const granted = new Set(input.grants.map((g) => g.app));
  const upstreams: Upstream[] = [];
  const skipped: Skipped[] = [];
  for (const server of MCP_SERVERS) {
    if (server.app === "management") continue;
    const prefix = prefixFor(server.app);
    if (!prefix) continue;
    const origin = input.origin(server.app);
    if (!granted.has(server.app)) {
      // With no address here and no grant, the product is not part of this Foxden: there is nothing to
      // ask anybody for, so it is left out rather than explained (the demo has no Pulse to grant).
      if (origin) skipped.push({ app: server.app, prefix, reason: "no_grant" });
      continue;
    }
    if (!input.linkedApps.has(server.app)) {
      skipped.push({ app: server.app, prefix, reason: "not_linked" });
      continue;
    }
    if (!origin) {
      skipped.push({ app: server.app, prefix, reason: "not_configured" });
      continue;
    }
    const role = input.grants.find((g) => g.app === server.app)?.role;
    upstreams.push({
      app: server.app,
      prefix,
      url: `${origin.replace(/\/+$/, "")}${server.path}`,
      ...(role ? { role } : {}),
    });
  }
  return { upstreams, skipped };
}

export async function resolveReach(
  db: DbOrTx,
  identityId: string,
  env: Record<string, string | undefined>,
): Promise<{ upstreams: Upstream[]; skipped: Skipped[]; managementRole: string | null }> {
  const [grants, links] = await Promise.all([
    grantsForIdentity(db, identityId),
    db
      .select({ app: appIdentities.app })
      .from(appIdentities)
      .where(eq(appIdentities.identityId, identityId)),
  ]);
  const plan = planReach({
    grants,
    linkedApps: new Set(links.map((l) => l.app)),
    origin: (app) => originFor(app, env),
  });
  const management = grants.find((g) => g.app === "management");
  return { ...plan, managementRole: management?.role ?? null };
}
