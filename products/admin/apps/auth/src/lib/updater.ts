/**
 * Admin's binding of the suite's updater client (`@codefox/shared/updates/updater-client`): the box updater's app id,
 * said once for the route and anything else that asks. The `admin-updater` service is in docker-compose.deploy.yml.
 * The installer never gives Admin's app `UPDATER_SECRET` (`src/config/deploy-env.test.ts`): the sign-in service
 * does not hold the key that orders a root-level update. Without it the app makes no call to the box updater, and the
 * server updates Admin as it updates every other product.
 */

import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

export const ADMIN_UPDATER: UpdaterEndpoint = { appId: "admin-updater" };

/**
 * What Products says about Admin's own updates (FL-56). The suite's Updates panel speaks for an app that holds its
 * updater's secret, so it is drawn only for an Admin paired with its updater by hand on a server with no control
 * service. Anywhere else the panel would say "no updater" on a box whose updater runs and updates Admin, so the page
 * draws Admin's row of the products table and, where the server cannot answer for it, a sentence saying what is so.
 * Never a command to copy.
 */
export function adminOwnUpdates(input: {
  canWrite: boolean;
  control: "on" | "off" | "unreachable";
  /** The app holds its updater's secret (`updaterConfigured(ADMIN_UPDATER)`): only an Admin paired by hand. */
  paired: boolean;
  /** The server's `updates` read answered for Admin. */
  known: boolean;
  name: string;
}): { panel: boolean; note: string | null } {
  const { canWrite, control, paired, known, name } = input;
  const panel = canWrite && control !== "on" && paired;
  if (!canWrite || panel || known) return { panel, note: null };
  if (control === "unreachable") return { panel, note: `The server is not answering, so ${name} cannot be updated or restarted from here just now.` };
  if (control === "on") return { panel, note: `The server did not say how ${name}'s own updates stand just now. Check again in a moment.` };
  return {
    panel,
    note: `This server's updater updates ${name}, and whether it installs new versions by itself is the server's setting. This server has not given the console the power to change either, so they are changed on the server itself.`,
  };
}
