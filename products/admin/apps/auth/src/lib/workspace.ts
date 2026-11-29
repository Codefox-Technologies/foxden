import { cache } from "react";
import { and, count, eq } from "drizzle-orm";
import { identities } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { db } from "@/db/client";
import { readAppMirror, type MirroredApp } from "@/modules/mirror/service";
import { configuredProviders, emailSignInConfig, entraConfig, googleOidcConfig } from "@/config/env";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { listIdentities } from "@/modules/identities/service";
import { workspaceProducts } from "./workspace-products";
import { consoleLinks, peopleShown } from "./console-apps";

/** Only declared deployments are probed. A hostname default is not an install. */
export const loadWorkspace = cache(async () => {
  await requireAdmin();
  const links = consoleLinks(process.env).filter(link => !link.current);
  const [mirrors, people, providers, totals] = await Promise.all([
    Promise.all(links.map(link => readAppMirror(link.id as MirroredApp))),
    listIdentities(db).then(peopleShown),
    loadStoredProviderKeys(db).then(keys => configuredProviders(keys)).catch(() => null),
    db.select({ total: count() }).from(identities).where(and(eq(identities.kind, "person"), eq(identities.status, "active"))),
  ]);
  return {
    products: workspaceProducts(process.env, mirrors), people, providers, activePeopleCount: totals[0]?.total ?? 0,
    signIn: [googleOidcConfig() ? "Google" : null, entraConfig() ? "Microsoft" : null, emailSignInConfig() ? "Email link" : null].filter((name): name is string => name !== null),
    checkedAt: new Date(),
  };
});
