import { eq } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { TOOL_BACKENDS } from "@codefox/shared/mcp/connect.ts";
import type { DbOrTx } from "@/db/client";
import { appIdentities } from "@/db/schema";
import { grantsForIdentity } from "@/modules/grants/service";
import { prefixFor } from "./names";
import type { Skipped, Upstream } from "./types";

/**
 * Decided per request from the database, never cached, so a revoked grant leaves the connection on the next
 * call. All three must hold: a live grant, an `app_identities` link (products resolve the caller by that user
 * id, never by email) and an origin this deployment knows. Admin is not here: its tools run in-process.
 */
export function planReach(input: {
  grants: ReadonlyArray<{ app: AppId; role?: string }>;
  linkedApps: ReadonlySet<AppId>;
  origin: (app: AppId) => string | null;
}): { upstreams: Upstream[]; skipped: Skipped[] } {
  const granted = new Set(input.grants.map((g) => g.app));
  const upstreams: Upstream[] = [];
  const skipped: Skipped[] = [];
  for (const server of TOOL_BACKENDS) {
    if (server.app === "management") continue;
    const prefix = prefixFor(server.app);
    if (!prefix) continue;
    const origin = input.origin(server.app);
    if (!granted.has(server.app)) {
      // With no address here and no grant the product is not part of this Foxden, so it is left out and not
      // explained.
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
