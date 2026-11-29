import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { resolveImportSources } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

/** POST { urls } → the recordings behind pasted links (a Drive folder, a playlist), each marked when already imported. */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return resolveImportSources(ctx, req);
}
