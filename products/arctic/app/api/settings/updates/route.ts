import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { applyUpdateRoute, autoUpdateRoute, updatesStatusRoute } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * One-click update status and control for Settings > Updates. The answers are the suite's
 * (`packages/shared/src/updates/status.ts`); who may ask, and the activity-log writes, are
 * lib/settings-handlers.ts, shared with the update tools.
 *
 * Admin-only, same reasoning as the fleet and config routes next door: this exposes and drives the install's own
 * upgrade path, which is an operator concern. Arctic owns its automatic-updates switch (an admin decision stored in
 * `app_secrets`), so `ownAuto` is passed and PATCH is open here; every other product's switch is the sidecar's.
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

/** Turn automatic updates on or off. Admin-only; body is `{ autoUpdate: boolean }`. */
export async function PATCH(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return autoUpdateRoute(ctx, req);
}
