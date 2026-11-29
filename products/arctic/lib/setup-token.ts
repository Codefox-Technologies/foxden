import { setupTokenMissing, setupTokenOk } from "@codefox/shared/auth/first-admin.ts";

/**
 * Who may create the first admin on a fresh install (pre-launch review).
 *
 * Cape, Corsac, Pampas and Library gate first-run behind a setup token; this is Arctic's `ARCTIC_SETUP_TOKEN`,
 * judged by the same shared rule (`setupTokenOk`). With a token set, only the `/signin?setup=<token>` link opens the
 * "create the admin account" form. Without one, anything opens it on a dev box or in a test, and nothing does in
 * production: a box whose vhost went live before anyone signed in, or a restore that emptied `users`, must not hand
 * the first admin to whoever posts first.
 *
 * It matters only while the install has no account at all; once an admin exists the route answers `closed` before
 * the token is ever consulted (app/api/auth/password/setup/route.ts), so a box that already has one is unaffected.
 * `scripts/install.sh` and `foxden init` generate the token and print the link, so a hand install is the only box
 * that has to be told.
 */
export function arcticSetupTokenOk(given: unknown, env: Record<string, string | undefined> = process.env): boolean {
  return setupTokenOk(given, env.ARCTIC_SETUP_TOKEN?.trim() || undefined, env.NODE_ENV);
}

/** Production with no `ARCTIC_SETUP_TOKEN`: first-run cannot open at all, so the setup screen names the fix. */
export function arcticSetupTokenMissing(env: Record<string, string | undefined> = process.env): boolean {
  return setupTokenMissing(env.ARCTIC_SETUP_TOKEN?.trim() || undefined, env.NODE_ENV);
}
