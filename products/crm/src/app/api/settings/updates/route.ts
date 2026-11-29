import { NextResponse } from "next/server";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { getAllowedUser } from "@/lib/session";
import { FENNEC_UPDATER } from "@/lib/updater";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Settings > Updates, over the suite's answers (`packages/shared/src/updates/status.ts`). This file is Fennec's part:
 * who may ask. Admin only, like the other settings that look after the install. The automatic-updates switch is the
 * sidecar's (`foxden update --auto on|off`), so there is no PATCH.
 */
async function admin(): Promise<NextResponse | null> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  return null;
}

export async function GET(): Promise<NextResponse> {
  const refused = await admin();
  if (refused) return refused;
  return NextResponse.json(
    await readUpdatesStatus({
      stamp: readBuildStamp(process.env),
      check: () => sidecarCheck(FENNEC_UPDATER),
      configured: updaterConfigured(FENNEC_UPDATER),
      journal: () => updaterStatus(FENNEC_UPDATER),
      notesUrl: releaseNotesUrl(process.env),
    }),
  );
}

export async function POST(req: Request): Promise<NextResponse> {
  const refused = await admin();
  if (refused) return refused;
  const body = await req.json().then(
    (parsed) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const a = await answerApply({
    body,
    configured: updaterConfigured(FENNEC_UPDATER),
    check: () => sidecarCheck(FENNEC_UPDATER),
    request: (tag) => requestUpdate(FENNEC_UPDATER, tag),
  });
  return NextResponse.json(a.body, { status: a.status });
}
