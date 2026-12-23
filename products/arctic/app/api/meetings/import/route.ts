import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { createImports, listImports } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return listImports(ctx);
}

export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return createImports(ctx, req);
}
