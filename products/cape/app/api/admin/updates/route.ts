import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { json, requireRole } from "@/lib/admin/http";
import { UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";

/**
 * Settings → Updates. Admin only: it shows and drives the install's own upgrade path. The answers are the suite's
 * (`@codefox/shared/updates/status`); this file is the part that is Cape's: who may ask.
 *   GET  → { check, stamp, updater, autoUpdate, autoEditable, notesUrl }
 *   POST { tag } → 202 { ok: true } once the updater sidecar has taken the job
 * There is no PUT: the automatic-updates switch is the sidecar's (`foxden update --auto on|off`).
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  return json(await readUpdatesStatus({
    stamp: readBuildStamp(process.env),
    check: () => sidecarCheck(UPDATER),
    configured: updaterConfigured(UPDATER),
    journal: () => updaterStatus(UPDATER),
    notesUrl: releaseNotesUrl(process.env),
  }));
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const body = await req.json().then((parsed: unknown) => (parsed && typeof parsed === "object" ? parsed : {}), () => undefined);
  const answer = await answerApply({
    body,
    configured: updaterConfigured(UPDATER),
    check: () => sidecarCheck(UPDATER),
    request: tag => requestUpdate(UPDATER, tag),
  });
  return json(answer.body, answer.status);
}
