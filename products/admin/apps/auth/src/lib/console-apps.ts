import { originFor, SUITE_APPS, suiteLinks, type SuiteApp, type SuiteLink } from "@codefox/shared/apps/registry.ts";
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

/**
 * Whether this server has an app an apex does not place. Such an app's registry row says
 * `fromApex: false` (it joined after the apex): an apex names no host for it, so it is here only where its own address
 * is named, which `foxden init` writes where it installs it. A server with an apex and without that app then names it in no
 * list, filter or tool of this console. Every other app answers yes, as before.
 */
export function presentHere(app: AppId, source: Record<string, string | undefined> = process.env): boolean {
  return SUITE_APPS.find((row) => row.id === app)?.fromApex !== false || originFor(app, source) !== null;
}

/** Every app id the console can name on this server, this console included. */
export function consoleAppIds(source: Record<string, string | undefined> = process.env): AppId[] {
  return APP_IDS.filter((app) => inSuite(app) && presentHere(app, source));
}

/** The registry's rows for those apps: name, tagline, origin variable. */
export function consoleApps(source: Record<string, string | undefined> = process.env): SuiteApp[] {
  return SUITE_APPS.filter((app) => inSuite(app.id) && presentHere(app.id, source));
}

/** The switcher's links as this console draws them: the other apps this installation declares, without Pulse. */
export function consoleLinks(source: Record<string, string | undefined> = process.env): SuiteLink[] {
  return suiteLinks("management", source).filter((link) => inSuite(link.id));
}

/** The grants a console page draws: a grant for a product the suite does not ship stays stored and is not shown. */
function grantsShown<T extends { app: AppId }>(grants: readonly T[]): T[] {
  return grants.filter((grant) => inSuite(grant.app));
}

/** People as a console page lists them, each with the grants it draws. */
export function peopleShown<P extends { apps: readonly { app: AppId }[] }>(people: readonly P[]): P[] {
  return people.map((person) => ({ ...person, apps: grantsShown(person.apps) }));
}
