import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/** With `UPDATER_SECRET` unset the app makes no call. */
export const CORSAC_UPDATER: UpdaterEndpoint = { appId: "corsac-updater" };
