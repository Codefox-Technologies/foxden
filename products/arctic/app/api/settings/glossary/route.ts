import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { glossaryView } from "@/lib/glossary-review";
import { GLOSSARY_LIMITS, setGlossaryRoute, withMeetingTerms } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * Every member reads it (the meeting page applies it to the transcript); only an admin changes it, because it
 * rewrites every meeting's notes. The suggestion queue is for admins only.
 * `?meetingId=` adds the meeting's own derived terms (`withMeetingTerms`).
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = ctx.role === "admin";
  const view = await withMeetingTerms(ctx, await glossaryView(ctx.orgId, admin), new URL(req.url).searchParams.get("meetingId"));
  return NextResponse.json({ ...view, canEdit: admin, limits: GLOSSARY_LIMITS });
}

/** Replaces the whole list. */
export async function PUT(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return setGlossaryRoute(ctx, req);
}
