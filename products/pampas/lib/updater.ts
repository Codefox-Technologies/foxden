import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Pampas's box updater: the `UPDATER_APP_ID` of this product's row on it. The URL and
 * secret are the suite's `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset the app makes no call.
 */
export const PAMPAS_UPDATER: UpdaterEndpoint = { appId: "pampas-updater" };
