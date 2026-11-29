import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { releaseNotesUrl } from "@codefox/shared/updates/status";
import { answerSuiteUpdate } from "@codefox/shared/updates/suite-update";
import { adminFeed } from "@/lib/admin-feed";
import { autoUpdateEnabled } from "@/lib/auto-update";
import { checkForUpdate } from "@/lib/updates";
import { requestRestart, requestUpdate, updaterConfigured, updaterStatus } from "@/lib/updater-client";

/**
 * Foxden Admin's Updates page reads Arctic's update status here and asks for the newest published build
 * (`@codefox/shared/updates/suite-update`). Signed with the feed secret, like the mirror; without it there is no
 * route. The update is still Arctic's own: its sidecar, asked with the secret only this app holds, and the
 * registry check Arctic's own Updates page uses. Arctic's in-app automatic-updates switch is reported (`ownAuto`)
 * and not changed from here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function answer(request: Request): Promise<Response> {
  return answerSuiteUpdate(request, {
    secret: adminFeed()?.secret ?? null,
    inputs: {
      stamp: readBuildStamp(process.env),
      check: () => checkForUpdate(),
      configured: updaterConfigured(),
      journal: () => updaterStatus(),
      ownAuto: autoUpdateEnabled(),
      notesUrl: releaseNotesUrl(process.env),
    },
    request: (tag) => requestUpdate(tag),
    // Admin's Restart button: the running build, recreated through the same sidecar (`requestRestart`).
    restart: (tag) => requestRestart(tag),
  });
}

export const GET = answer;
export const POST = answer;
