import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * The `UPDATER_APP_ID` of this product's row on the box updater. With `UPDATER_SECRET` unset the app makes
 * no call.
 */
export const FENNEC_UPDATER: UpdaterEndpoint = { appId: "fennec-updater" };
