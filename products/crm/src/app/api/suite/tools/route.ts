import { eq } from "drizzle-orm";
import { codefoxAuthConfig, features } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { buildAuditContext } from "@/mcp/audit";
import { buildWriteLayer, crm } from "@/mcp/runtime";
import { buildServer } from "@/mcp/server";
import { createSuiteAwareAuthenticate } from "@/mcp/suite-auth";
import { createToolEndpoint } from "@/mcp/tool-endpoint";
import { decideAccess } from "@/modules/access/feed";
import { enabledIntegrations } from "@/modules/settings/integrations";
import { getSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Fennec's tools for the `foxden` gateway. Each call carries a 60-second suite token naming its user, who
 * becomes the actor, so every change is audited to the real caller. With CODEFOX_AUTH_ISSUER unset every
 * request is refused. Each dispatch reads the directive state first (a disabled key, identity or tool, or
 * a daily ceiling, refuses it) and writes one audit row after (`buildAuditContext`).
 */
const endpoint = createToolEndpoint({
  // Only the suite gateway's per-call token, resolved by `app_user_id` (suite-auth.ts).
  authenticate: createSuiteAwareAuthenticate({
    issuer: () => codefoxAuthConfig()?.issuer ?? null,
    findUser: async (id) =>
      (await db.select({ id: users.id, role: users.role, disabledAt: users.disabledAt }).from(users).where(eq(users.id, id)).limit(1))[0] ?? null,
    allowAccess: async (userId) => (await decideAccess(userId)).allow,
  }),
  // A module switched off, or an integration with no credentials, does not list its tools.
  toolsFor: (caller) =>
    buildServer(crm, buildWriteLayer(caller), caller, buildAuditContext(caller), features.enabledModules(), enabledIntegrations()),
  largeBodies: () => features.module("documents"),
  // The business clock may be the instance's own row: read before the call, as every page does.
  beforeRequest: async () => {
    await getSettings(db);
  },
});

export async function POST(req: Request): Promise<Response> {
  return endpoint(req);
}
