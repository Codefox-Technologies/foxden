import { NextResponse } from "next/server";
import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { getCurrentAdmin } from "@/lib/session";
import { ADMIN_UPDATER } from "@/lib/updater";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owners only: 401 without a console session, 403 for a `member`. The answers are the suite's
 * (`packages/shared/src/updates/settings-route.ts`).
 */
async function owner(action: "read" | "apply"): Promise<NextResponse | null> {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (admin.role !== "owner") return NextResponse.json({ error: "Owners only" }, { status: 403 });
  // The demo may read what is running here, never ask for an update.
  if (action === "apply" && isDemoVisitor(admin)) return NextResponse.json({ error: DEMO_KEEPS_OFF }, { status: 403 });
  return null;
}

export const { GET, POST } = updatesRoute({ updater: ADMIN_UPDATER, guard: owner });
