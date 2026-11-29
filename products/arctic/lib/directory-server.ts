import "server-only";
import { config } from "./app-config";
import { externalDirectory, MEMBERSHIP_ADMIN_URL_KEY, type ExternalDirectory } from "./directory";

/**
 * `externalDirectory` with the settings panel connected — same arrangement as
 * `lib/sso-identity-server.ts`. `MEMBERSHIP_ADMIN_URL` is in `CONFIG_FIELDS`,
 * so an admin can switch the mode on (or off, with a stored empty string)
 * without editing the box's .env. `directory.ts` stays pure for its tests.
 */
export function currentExternalDirectory(
  env: NodeJS.ProcessEnv = process.env,
): ExternalDirectory | null {
  return externalDirectory({ [MEMBERSHIP_ADMIN_URL_KEY]: config(MEMBERSHIP_ADMIN_URL_KEY, env) });
}
