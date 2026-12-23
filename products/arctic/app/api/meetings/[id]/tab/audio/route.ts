import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { receiveTabAudio } from "@/lib/tab-capture/handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** `{ ended }` in the answer says whether to stop capturing. */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return receiveTabAudio(ctx, req, id);
}
