import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Where this install's updater sidecar is: the `UPDATER_APP_ID` of the `updater` service in
 * docker-compose.deploy.yml. The URL and the secret are `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset
 * the app makes no call and Settings > Updates only shows the `foxden update` commands.
 */
export const UPDATER: UpdaterEndpoint = { appId: "communications-updater" };

/** Settings > Updates as it reads: the running build, the newest release and the sidecar's journal. */
export function updatesStatus() {
  return readUpdatesStatus({
    stamp: readBuildStamp(process.env),
    check: () => sidecarCheck(UPDATER),
    configured: updaterConfigured(UPDATER),
    journal: () => updaterStatus(UPDATER),
    notesUrl: releaseNotesUrl(process.env),
  });
}

/** Settings > Updates' Update button: the release it offered, checked again, then asked of the sidecar. */
export function applyUpdate(body: unknown) {
  return answerApply({
    body,
    configured: updaterConfigured(UPDATER),
    check: () => sidecarCheck(UPDATER),
    request: (tag) => requestUpdate(UPDATER, tag),
  });
}
