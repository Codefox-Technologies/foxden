import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { listMeetingsRoute } from "@/lib/secret/handlers";

export const dynamic = "force-dynamic";

/** Sealed heads only. */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return listMeetingsRoute(ctx);
}
