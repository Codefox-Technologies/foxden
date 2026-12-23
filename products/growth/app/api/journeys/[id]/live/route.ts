import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { hereNow, journeyFeed } from "@/lib/journeys/feed";
import { journeyWithVersions } from "@/lib/journeys/journeys";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const db = getDb();
  const j = await journeyWithVersions(db, id);
  if (!j) return Response.json({ error: "There is no such journey." }, { status: 404 });
  const def = (j.live ?? j.draft)!.definition;
  const [feed, here] = await Promise.all([journeyFeed(db, id, def), hereNow(db, id)]);
  return Response.json(
    {
      feed: feed.map((f) => ({
        id: f.id,
        at: f.at.toISOString(),
        who: f.who,
        what: f.what,
        stepId: f.stepId,
      })),
      here,
      state: j.journey.state,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
