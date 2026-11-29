import { NextResponse } from "next/server";
import { isSidecarEnabled } from "@/features/sidecar/config";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function unavailable() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

/** The private implementation is absent from the request path unless enabled. */
export async function GET(req: Request, ctx: Ctx) {
  if (!isSidecarEnabled()) return unavailable();
  const { getSidecarRoute } = await import("@/features/sidecar/server");
  return getSidecarRoute(req, ctx);
}

/** Mutations share the same fail-closed distribution boundary as reads. */
export async function POST(req: Request, ctx: Ctx) {
  if (!isSidecarEnabled()) return unavailable();
  const { postSidecarRoute } = await import("@/features/sidecar/server");
  return postSidecarRoute(req, ctx);
}
