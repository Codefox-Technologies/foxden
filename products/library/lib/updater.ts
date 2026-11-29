import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Where this install's updater sidecar is: the `UPDATER_APP_ID` of the `updater` service in
 * docker-compose.deploy.yml. The URL and the secret are `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset
 * the app makes no call and Settings > Updates only shows the `foxden update` commands.
 */
export const UPDATER: UpdaterEndpoint = { appId: "library-updater" };

/**
 * Settings > Updates' status, as `GET /api/settings/updates` and MCP's `describe_updates` answer it: the suite's
 * reading (`@codefox/shared/updates/status`) over this install's sidecar. Who may ask is the caller's to decide.
 */
export function libraryUpdatesStatus() {
  return readUpdatesStatus({
    stamp: readBuildStamp(process.env),
    check: () => sidecarCheck(UPDATER),
    configured: updaterConfigured(UPDATER),
    journal: () => updaterStatus(UPDATER),
    notesUrl: releaseNotesUrl(process.env),
  });
}

/**
 * Settings > Updates' Update, as `POST /api/settings/updates` and MCP's `apply_update` ask it: `{ tag }`, checked to be
 * the current release, then handed to the sidecar, which snapshots, rolls and puts the old build back if the new one
 * does not come up healthy. Who may ask is the caller's to decide.
 */
export function applyLibraryUpdate(body: unknown) {
  return answerApply({ body, configured: updaterConfigured(UPDATER), check: () => sidecarCheck(UPDATER), request: (tag) => requestUpdate(UPDATER, tag) });
}
