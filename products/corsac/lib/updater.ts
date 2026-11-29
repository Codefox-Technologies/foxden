import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Corsac's updater sidecar: the `UPDATER_APP_ID` of the `updater` service in compose.prod.yaml. The URL and
 * secret are the suite's `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset the app makes no call.
 */
export const CORSAC_UPDATER: UpdaterEndpoint = { appId: "corsac-updater" };
