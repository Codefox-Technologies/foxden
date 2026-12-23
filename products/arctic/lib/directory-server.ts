import "server-only";
import { config } from "./app-config";
import { externalDirectory, MEMBERSHIP_ADMIN_URL_KEY, type ExternalDirectory } from "./directory";

/**
 * `externalDirectory` with the saved settings: an admin can switch the mode on, or off with a stored empty
 * string.
 */
export function currentExternalDirectory(
  env: NodeJS.ProcessEnv = process.env,
): ExternalDirectory | null {
  return externalDirectory({ [MEMBERSHIP_ADMIN_URL_KEY]: config(MEMBERSHIP_ADMIN_URL_KEY, env) });
}
