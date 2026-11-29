import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { answerSuiteUpdate } from "@codefox/shared/updates/suite-update.ts";
import { requestRestart, requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { PAMPAS_UPDATER } from "@/lib/updater";

/**
 * Codefox Admin's Updates page reads Pampas' update status here and asks for the newest published build
 * (`@codefox/shared/updates/suite-update`). Signed with the feed secret, like the mirror; without it there is no
 * route. The update is still Pampas' own: its sidecar, asked with the secret only this app holds.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function answer(request: Request): Promise<Response> {
  return answerSuiteUpdate(request, {
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    inputs: {
      stamp: readBuildStamp(process.env),
      check: () => sidecarCheck(PAMPAS_UPDATER),
      configured: updaterConfigured(PAMPAS_UPDATER),
      journal: () => updaterStatus(PAMPAS_UPDATER),
      notesUrl: releaseNotesUrl(process.env),
    },
    request: (tag) => requestUpdate(PAMPAS_UPDATER, tag),
    // Admin's Restart button: the running build, recreated through the same sidecar (`requestRestart`).
    restart: (tag) => requestRestart(PAMPAS_UPDATER, tag),
  });
}

export const GET = answer;
export const POST = answer;
