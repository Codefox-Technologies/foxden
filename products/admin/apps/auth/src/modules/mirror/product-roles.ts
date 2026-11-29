import { and, eq, isNull } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import { appGrants, appIdentities } from "@/db/schema";
import { isMirroredApp, readAppMirror, roleScopeOf, type MirroredApp } from "./service";

/**
 * What each product's OWN `users.role` says about one person, read from each product's mirror. Shared by the person
 * drawer (`readProductRolesAction`) and Admin's MCP tool, so both answer the same thing.
 *
 * `null` for an app means "unknown", not "no role": the product is unreachable, predates the mirror's `roles` field,
 * or has no linked account for this identity yet. `scopes` names the products that follow this console's role
 * (`roleScope`), with the sentence to show; it covers apps held but not linked yet too.
 */
export async function readProductRoles(db: DbOrTx, identityId: string): Promise<{
  roles: Partial<Record<AppId, string | null>>;
  scopes: Partial<Record<AppId, string>>;
}> {
  const [links, held] = await Promise.all([
    db
      .select({ app: appIdentities.app, externalUserId: appIdentities.externalUserId })
      .from(appIdentities)
      .where(eq(appIdentities.identityId, identityId)),
    db
      .select({ app: appGrants.app })
      .from(appGrants)
      .where(and(eq(appGrants.identityId, identityId), isNull(appGrants.revokedAt))),
  ]);

  const linkOf = new Map(links.map((l) => [l.app, l.externalUserId]));
  const apps = [...new Set([...links, ...held].map((r) => r.app))].filter((app): app is MirroredApp =>
    isMirroredApp(app),
  );

  const roles: Partial<Record<AppId, string | null>> = {};
  const scopes: Partial<Record<AppId, string>> = {};
  await Promise.all(
    apps.map(async (app) => {
      const mirror = await readAppMirror(app);
      const externalUserId = linkOf.get(app);
      if (externalUserId) roles[app] = mirror.roles?.[externalUserId] ?? null;
      const scope = roleScopeOf(mirror);
      if (scope.follows) scopes[app] = scope.text;
    }),
  );
  return { roles, scopes };
}
