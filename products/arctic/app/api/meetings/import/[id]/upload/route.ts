import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { receiveImportChunk } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * PUT ?offset=N, the raw bytes as the body: one chunk of an upload, in order.
 * The body is read as a stream and written where it belongs; it is never
 * buffered whole.
 */
export async function PUT(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return receiveImportChunk(ctx, req, id);
}
