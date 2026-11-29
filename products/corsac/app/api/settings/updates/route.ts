import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { CORSAC_UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Settings > Updates, over the suite's answers (`packages/shared/src/updates/status.ts`). This file is Corsac's part:
 * who may ask. Admins only, like the rest of the instance settings. The automatic-updates switch is the sidecar's
 * (`foxden update --auto on|off`), so there is no PATCH.
 */
async function admin(): Promise<Response | null> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (user.role !== "admin") return Response.json({ code: "forbidden" }, { status: 403 });
  return null;
}

export async function GET(): Promise<Response> {
  const refused = await admin();
  if (refused) return refused;
  return Response.json(
    await readUpdatesStatus({
      stamp: readBuildStamp(process.env),
      check: () => sidecarCheck(CORSAC_UPDATER),
      configured: updaterConfigured(CORSAC_UPDATER),
      journal: () => updaterStatus(CORSAC_UPDATER),
      notesUrl: releaseNotesUrl(process.env),
    }),
  );
}

export async function POST(req: Request): Promise<Response> {
  const refused = await admin();
  if (refused) return refused;
  const body = await req.json().then(
    (parsed) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const a = await answerApply({
    body,
    configured: updaterConfigured(CORSAC_UPDATER),
    check: () => sidecarCheck(CORSAC_UPDATER),
    request: (tag) => requestUpdate(CORSAC_UPDATER, tag),
  });
  return Response.json(a.body, { status: a.status });
}
