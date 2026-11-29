import { consoleLinks } from "./console-apps";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/** Match the suite switcher: explicit origins or declared suite membership.
 * An apex alone must not offer every product. Existing grants remain visible
 * so an administrator can revoke access even after removing a deployment. */
export function configuredApps(source: Record<string, string | undefined> = process.env): AppId[] {
  return consoleLinks(source)
    .map((app) => app.id)
    .filter((app) => APP_ROLE_VOCABULARY[app].length > 0);
}

/**
 * The products installed beside this Admin: the People table's columns without the console itself, which is the
 * Products page's rows. A page that lists products (AI, limits and models, events, access changes) starts here, so
 * a product nobody installed is never drawn and one that is added appears.
 */
export function installedProducts(source: Record<string, string | undefined> = process.env): AppId[] {
  return configuredApps(source).filter((app) => app !== "management");
}
