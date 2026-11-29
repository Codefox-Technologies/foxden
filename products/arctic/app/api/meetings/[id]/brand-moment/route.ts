import { NextResponse } from "next/server";
import { isBrandMomentEnabled } from "@/features/sidecar/brand-moment/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function unavailable() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

/**
 * The private implementation is absent from the request path unless enabled —
 * the same fail-closed boundary the Sidecar route draws, and for the same
 * reason: a distribution without the feature must not merely refuse, it must
 * not import the module at all.
 */
export async function GET(req: Request, ctx: Ctx) {
  if (!isBrandMomentEnabled()) return unavailable();
  const { getBrandMomentRoute } = await import("@/features/sidecar/brand-moment/server");
  return getBrandMomentRoute(req, ctx);
}

/** Mutations share the same boundary. Authority is checked inside. */
export async function POST(req: Request, ctx: Ctx) {
  if (!isBrandMomentEnabled()) return unavailable();
  const { postBrandMomentRoute } = await import("@/features/sidecar/brand-moment/server");
  return postBrandMomentRoute(req, ctx);
}
