import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Where this install's updater sidecar is: the `UPDATER_APP_ID` of the `updater` service in
 * docker-compose.deploy.yml. The URL and the secret are `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset
 * the app makes no call and Admin > Updates only shows the `foxden update` commands.
 */
export const UPDATER: UpdaterEndpoint = { appId: "cape-updater" };
