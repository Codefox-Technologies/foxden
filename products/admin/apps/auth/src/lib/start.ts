import { cache } from "react";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { identities, invitations } from "@/db/schema";
import { emailSignInConfig, entraConfig, googleOidcConfig } from "@/config/env";
import { APP_AI_TIERS } from "@/modules/llm/readiness";
import { getOrg } from "@/modules/orgs/service";
import { loadOverviewNumbers, startSteps, stillStarting, type StartStep } from "./overview";
import { loadWorkspace } from "./workspace";
import { controlConfig, rememberedControlRead } from "@/modules/server-control/client";
import { backupsView, type BackupsView } from "@/modules/server-control/readers";

/** What the server says of its backups, or null while Admin cannot ask it. Remembered a minute: every page asks. */
export const readBackups = async (): Promise<BackupsView | null> => (controlConfig() ? backupsView(await rememberedControlRead("backups", 60_000)) : null);

/**
 * The first-run steps, or null once the workspace is past them. Every console page asks (the guide strip rides in
 * the shell), so the question is answered by two counts first, and the products are read only for a workspace that
 * is still starting: an established one pays one small query and nothing else.
 */
export const loadStart = cache(async (orgId: string): Promise<StartStep[] | null> => {
  const signIn = [googleOidcConfig(), entraConfig(), emailSignInConfig()].filter(Boolean).map(() => "set");
  const [people, invited] = await Promise.all([
    db.select({ total: count() }).from(identities).where(and(eq(identities.kind, "person"), eq(identities.status, "active"))),
    db.select({ total: count() }).from(invitations).where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, sql`now()`))),
  ]);
  if (!stillStarting({ signIn, people: people[0]?.total ?? 0, invitations: invited[0]?.total ?? 0 })) return null;

  const [workspace, numbers, org, backups] = await Promise.all([loadWorkspace(), loadOverviewNumbers(db), getOrg(db, orgId), readBackups()]);
  return startSteps({
    company: org ? { name: org.name, domain: org.domain } : null,
    signIn: workspace.signIn,
    products: workspace.products,
    people: numbers.people,
    invitations: numbers.invitations,
    providers: workspace.providers,
    needsAi: workspace.products.some((product) => APP_AI_TIERS[product.id].length > 0),
    assistantConnected: numbers.assistantConnected,
    mail: emailSignInConfig() !== null,
    backupsLeave: backups && backups.destination !== null,
  });
});
