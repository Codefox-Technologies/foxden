import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { installWideRefusal } from "@/lib/playground-limits";
import { loadSetupFacts } from "@/lib/onboarding";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  // The playground (lib/playground.ts): a workspace admin is not the box's.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  return NextResponse.json(await loadSetupFacts(ctx), { headers: { "Cache-Control": "private, no-store" } });
}
