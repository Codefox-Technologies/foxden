import { SUITE_APPS, suiteLinks, type SuiteLink } from "@codefox/shared/apps/registry.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";

/**
 * What this console shows and offers.
 *
 * Pulse is Codefox's own delivery tool and is not shipped with the suite (product owner). No page of
 * the console lists it, offers access to it, links to it or counts it, whatever the server's environment names: a
 * workspace that bought the suite must never meet a product it cannot have. Its stored id stays in `APP_IDS` (an
 * enum value in the database is not removed), and the plumbing an installation of Pulse already uses, its sign-in
 * client and its feed, is not the console and is left as it is.
 *
 * Every list a console page draws starts from one of these, never from `APP_IDS`, `SUITE_APPS` or `suiteLinks`.
 */
export const NOT_SHIPPED: readonly AppId[] = ["pulse"];

/** Is this an app the console shows? */
export function inSuite(app: AppId): boolean {
  return !NOT_SHIPPED.includes(app);
}

/** Every app id the console can name, this console included. */
export const CONSOLE_APP_IDS: readonly AppId[] = APP_IDS.filter(inSuite);

/** The registry's rows for those apps: name, tagline, origin variable. */
export const CONSOLE_APPS = SUITE_APPS.filter((app) => inSuite(app.id));

/** The switcher's links as this console draws them: the other apps this installation declares, without Pulse. */
export function consoleLinks(source: Record<string, string | undefined> = process.env): SuiteLink[] {
  return suiteLinks("management", source).filter((link) => inSuite(link.id));
}

/** The grants a console page draws: a grant for a product the suite does not ship stays stored and is not shown. */
export function grantsShown<T extends { app: AppId }>(grants: readonly T[]): T[] {
  return grants.filter((grant) => inSuite(grant.app));
}

/** People as a console page lists them, each with the grants it draws. */
export function peopleShown<P extends { apps: readonly { app: AppId }[] }>(people: readonly P[]): P[] {
  return people.map((person) => ({ ...person, apps: grantsShown(person.apps) }));
}
