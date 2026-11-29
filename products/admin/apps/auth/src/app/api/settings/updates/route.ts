import { NextResponse } from "next/server";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sidecarCheck } from "@codefox/shared/updates/registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status.ts";
import { requestUpdate, updaterConfigured, updaterStatus } from "@codefox/shared/updates/updater-client.ts";
import { getCurrentAdmin } from "@/lib/session";
import { ADMIN_UPDATER } from "@/lib/updater";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Status and one-click control for the Updates page. The answers are the suite's
 * (`packages/shared/src/updates/status.ts`); this file is the part that is Admin's: who may ask.
 *
 * Owners only, like every other write in this console: this drives the install's own upgrade path, which is an
 * operator concern. 401 without a console session, 403 for a `member`. There is no PATCH: the automatic-updates
 * switch is the sidecar's (`foxden update --auto on|off`).
 */
async function owner({ toChange = false } = {}): Promise<NextResponse | null> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (admin.role !== "owner") return NextResponse.json({ error: "Owners only" }, { status: 403 });
  // The playground's shared demo may read what is running here, never ask for an update (`maySetUp`).
  if (toChange && isDemoVisitor(admin)) return NextResponse.json({ error: DEMO_KEEPS_OFF }, { status: 403 });
  return null;
}

export async function GET() {
  const refused = await owner();
  if (refused) return refused;
  return NextResponse.json(
    await readUpdatesStatus({
      stamp: readBuildStamp(process.env),
      check: () => sidecarCheck(ADMIN_UPDATER),
      configured: updaterConfigured(ADMIN_UPDATER),
      journal: () => updaterStatus(ADMIN_UPDATER),
      notesUrl: releaseNotesUrl(process.env),
    }),
  );
}

export async function POST(req: Request) {
  const refused = await owner({ toChange: true });
  if (refused) return refused;
  const body = await req.json().then(
    (parsed) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const a = await answerApply({
    body,
    configured: updaterConfigured(ADMIN_UPDATER),
    check: () => sidecarCheck(ADMIN_UPDATER),
    request: (tag) => requestUpdate(ADMIN_UPDATER, tag),
  });
  return NextResponse.json(a.body, { status: a.status });
}
