import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { retryImport } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** POST → run a failed import again. */
export async function POST(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  return retryImport(ctx, id);
}
