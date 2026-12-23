import { updaterAnswers } from "@codefox/shared/updates/settings-route.ts";
import type { UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Where this install's box updater is: the `UPDATER_APP_ID` of this product's row on it
 * (set by `foxden update`). The URL and the secret are `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset
 * the app makes no call and Settings > Updates only shows the `foxden update` commands.
 */
export const UPDATER: UpdaterEndpoint = { appId: "communications-updater" };

const answers = updaterAnswers(UPDATER);

/** Settings > Updates as it reads: the running build, the newest release and the box updater's journal. */
export const updatesStatus = answers.status;

/** Settings > Updates' Update button: the release it offered, checked again, then asked of the box updater. */
export const applyUpdate = answers.apply;
