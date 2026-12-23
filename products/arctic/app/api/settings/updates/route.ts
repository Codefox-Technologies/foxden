import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { applyUpdateRoute, autoUpdateRoute, updatesStatusRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * Admin-only: it drives the install's own upgrade. Arctic owns its automatic-updates switch (`app_secrets`),
 * so `ownAuto` is passed and PATCH is open here; every other product's switch is the box updater's.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return updatesStatusRoute(ctx);
}

export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return applyUpdateRoute(ctx, req);
}

export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return autoUpdateRoute(ctx, req);
}
