import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { installWideRefusal } from "@/lib/playground-limits";
import { activeProvider } from "@/lib/bot";
import { fleetHealth } from "@/lib/bot/fleet";

export const dynamic = "force-dynamic";

/**
 * Notetaker fleet status for Settings → System — is the bot service up, and how
 * many meetings could start right now.
 *
 * Admin-only: it exposes the install's operational capacity, which is an
 * operator concern, not something a member needs (same reasoning as the members
 * endpoint next door). Read-only — it runs the same `/health` probe dispatch
 * uses, so it reports exactly the state routing sees, and takes no action.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  // The playground (lib/playground.ts): a workspace admin is not the box's.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  // Demo mode has no fleet to report — say so rather than probing nothing.
  if (activeProvider() === "simulated") {
    return NextResponse.json({ provider: "simulated" });
  }
  return NextResponse.json({ provider: "selfhosted", ...(await fleetHealth()) });
}
