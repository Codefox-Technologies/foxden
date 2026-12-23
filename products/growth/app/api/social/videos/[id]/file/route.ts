import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { videoResponse } from "@/lib/social/video-response";
import { videoRow } from "@/lib/social/videos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Signed in. Answers one `Range` (206), so the player can seek; streamed out of the store, never held whole. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const v = await videoRow(getDb(), id);
  if (!v || v.state !== "ready") return new Response("Not found", { status: 404 });
  const download = new URL(req.url).searchParams.get("download") === "1";
  const name = `${(v.name || "video").replace(/[^\w .-]+/g, "").trim() || "video"}.mp4`;
  return videoResponse(req, v, `${download ? "attachment" : "inline"}; filename="${name}"`);
}
