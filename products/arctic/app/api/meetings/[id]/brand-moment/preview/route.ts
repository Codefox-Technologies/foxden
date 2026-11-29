import { NextResponse } from "next/server";
import { isBrandMomentEnabled } from "@/features/sidecar/brand-moment/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The operator's preview stream. Same fail-closed boundary as the state route;
 * the tenant scoping and the asset-id resolution happen inside.
 */
export async function GET(req: Request, ctx: Ctx) {
  if (!isBrandMomentEnabled()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const { getBrandMomentPreviewRoute } = await import("@/features/sidecar/brand-moment/server");
  return getBrandMomentPreviewRoute(req, ctx);
}
