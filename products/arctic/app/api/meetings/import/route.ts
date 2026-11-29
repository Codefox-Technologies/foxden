import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { createImports, listImports } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

/**
 * Importing existing recordings as past meetings. The rules are
 * lib/import/handlers.ts, shared with the MCP tools.
 *
 *   GET   → what this box can import from, and this person's imports of the last week
 *   POST  → { items, visibility?, title?, startedAt? }: one meeting per recording
 */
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
