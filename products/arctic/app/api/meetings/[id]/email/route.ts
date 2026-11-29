import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { EMAIL_NOTES_DISABLED } from "@/lib/email-notes";

export const dynamic = "force-dynamic";

/**
 * POST /api/meetings/[id]/email used to send a copy of the notes by email.
 * That is switched off for good (lib/email-notes.ts says why); the route stays
 * so an old tab gets a reason instead of a 404. It reads nothing and sends nothing.
 */
export async function POST() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ error: EMAIL_NOTES_DISABLED }, { status: 403 });
}
