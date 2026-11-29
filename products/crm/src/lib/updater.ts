import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Fennec's updater sidecar: the `UPDATER_APP_ID` of the `updater` service in
 * docker-compose.deploy.yml. The URL and secret are the suite's `UPDATER_URL` and
 * `UPDATER_SECRET`; with the secret unset the app makes no call.
 */
export const FENNEC_UPDATER: UpdaterEndpoint = { appId: "fennec-updater" };
