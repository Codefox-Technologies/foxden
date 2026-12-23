import { setupTokenMissing, setupTokenOk } from "@codefox/shared/auth/first-admin.ts";

/**
 * Who may create the first admin. With `ARCTIC_SETUP_TOKEN` set, only the `/signin?setup=<token>` link opens
 * the form. Without one it opens only outside production: a fresh box, or a restore that emptied `users`, must
 * not hand the first admin to whoever posts first. Once an admin exists it no longer matters.
 */
export function arcticSetupTokenOk(given: unknown, env: Record<string, string | undefined> = process.env): boolean {
  return setupTokenOk(given, env.ARCTIC_SETUP_TOKEN?.trim() || undefined, env.NODE_ENV);
}

/** First run cannot open at all, so the setup screen names the fix. */
export function arcticSetupTokenMissing(env: Record<string, string | undefined> = process.env): boolean {
  return setupTokenMissing(env.ARCTIC_SETUP_TOKEN?.trim() || undefined, env.NODE_ENV);
}
