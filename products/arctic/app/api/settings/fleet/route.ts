import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { installWideRefusal } from "@/lib/playground-limits";
import { activeProvider } from "@/lib/bot";
import { fleetHealth } from "@/lib/bot/fleet";

export const dynamic = "force-dynamic";

/**
 * Admin-only: it shows the install's capacity. Runs the same `/health` probe dispatch uses, so it reports what
 * routing sees.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  if (activeProvider() === "simulated") {
    return NextResponse.json({ provider: "simulated" });
  }
  return NextResponse.json({ provider: "selfhosted", ...(await fleetHealth()) });
}
