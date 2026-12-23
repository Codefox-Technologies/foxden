import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { openUpload } from "@/lib/social/videos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The same person's upload of the same file within the day is found again, with the parts already there. */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const body = (await req.json().catch(() => null)) as { name?: unknown; bytes?: unknown; mime?: unknown } | null;
  if (!body) return Response.json({ error: "Say the video's name, size and kind." }, { status: 400 });
  const done = await openUpload(getDb(), user, body);
  if ("error" in done) return Response.json(done, { status: 400 });
  const v = done.video;
  return Response.json({ id: v.id, parts: v.parts, partBytes: v.partBytes, received: v.received, resumed: done.resumed }, { status: done.resumed ? 200 : 201 });
}
