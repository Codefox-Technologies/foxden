import { NextResponse } from "next/server";
import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { getAllowedUser } from "@/lib/session";
import { FENNEC_UPDATER } from "@/lib/updater";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin only. The automatic-updates switch is the updater's (`foxden update --auto on|off`), so there is
 * no PATCH.
 */
async function admin(): Promise<NextResponse | null> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  return null;
}

export const { GET, POST } = updatesRoute({ updater: FENNEC_UPDATER, guard: admin });
