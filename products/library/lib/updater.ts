import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Where this install's box updater is: the `UPDATER_APP_ID` of this product's row on it
 * (set by `foxden update`). The URL and the secret are `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset
 * the app makes no call and Settings > Updates only shows the `foxden update` commands.
 */
export const UPDATER: UpdaterEndpoint = { appId: "library-updater" };
