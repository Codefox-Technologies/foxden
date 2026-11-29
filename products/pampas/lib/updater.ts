import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterEndpoint } from "@codefox/shared/updates/updater-client.ts";

/**
 * Pampas's updater sidecar: the `UPDATER_APP_ID` of the `updater` service in docker-compose.deploy.yml. The URL and
 * secret are the suite's `UPDATER_URL` and `UPDATER_SECRET`; with the secret unset the app makes no call.
 */
export const PAMPAS_UPDATER: UpdaterEndpoint = { appId: "pampas-updater" };

/** Settings > Updates' status (the running build, the newest one, the sidecar's journal): the page's route and MCP's get_update_status. */
export function pampasUpdatesStatus() {
  return readUpdatesStatus({
    stamp: readBuildStamp(process.env),
    check: () => sidecarCheck(PAMPAS_UPDATER),
    configured: updaterConfigured(PAMPAS_UPDATER),
    journal: () => updaterStatus(PAMPAS_UPDATER),
    notesUrl: releaseNotesUrl(process.env),
  });
}

/** Settings > Updates' Update button, `body` as the page posts it (`{ tag? }`): the page's route and MCP's apply_update. */
export function applyPampasUpdate(body: unknown) {
  return answerApply({
    body,
    configured: updaterConfigured(PAMPAS_UPDATER),
    check: () => sidecarCheck(PAMPAS_UPDATER),
    request: (tag) => requestUpdate(PAMPAS_UPDATER, tag),
  });
}
