import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { disconnectDrive } from "@/lib/import/handlers";

export const dynamic = "force-dynamic";

/** DELETE → forget this person's Google Drive connection. */
export async function DELETE() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return disconnectDrive(ctx);
}
