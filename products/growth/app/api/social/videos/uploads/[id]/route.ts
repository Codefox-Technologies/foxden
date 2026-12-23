import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { finishUpload, getVideo, stopUpload } from "@/lib/social/videos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const db = getDb();
  const done = await finishUpload(db, user, id);
  if ("error" in done) return Response.json(done, { status: 400 });
  return Response.json(await getVideo(db, id));
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const done = await stopUpload(getDb(), user, id);
  if ("error" in done) return Response.json(done, { status: 400 });
  return Response.json(done);
}
