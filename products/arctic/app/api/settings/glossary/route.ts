import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { glossaryView } from "@/lib/glossary-review";
import { GLOSSARY_LIMITS, setGlossaryRoute, withMeetingTerms } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

/**
 * The org's meeting glossary: names and terms, and how each one gets misheard.
 *
 * Same read/write split as branding: every member reads it (the meeting page
 * runs its spelling pass over the transcript it shows, and a member should be
 * able to see why a word was changed), and only an admin changes it, because
 * it rewrites every meeting's notes.
 *
 * The read carries each term's stats (meetings, hits, last seen), and for an
 * admin the suggestion queue the meeting scans fill (lib/glossary-review.ts).
 *
 * `?meetingId=` extends the list with the meeting's own derived terms
 * (`withMeetingTerms`, lib/settings-handlers.ts). The meeting page's spelling
 * pass asks this way (components/useGlossaryFix.ts); without the parameter the
 * response is the stored list, unchanged.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = ctx.role === "admin";
  const view = await withMeetingTerms(ctx, await glossaryView(ctx.orgId, admin), new URL(req.url).searchParams.get("meetingId"));
  return NextResponse.json({ ...view, canEdit: admin, limits: GLOSSARY_LIMITS });
}

/** Replace the whole list: `{ entries: [{ term, soundsLike?, note? }] }`. An empty list clears it. */
export async function PUT(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return setGlossaryRoute(ctx, req);
}
