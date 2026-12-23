import { isThumbSize, thumbnailBytes, thumbnailSource, thumbnailTag } from "@/lib/core/card/thumbs";
import { withReadSnapshot } from "@/lib/db/tx";
import { errorResponse, sessionActor } from "@/lib/io/http";

/**
 * Never the full image. Access is re-checked on every request, before a 304 too, so a viewer who loses the
 * record stops getting it at once. `private, no-cache`: the browser may keep the bytes but must ask again each
 * time.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const id = (await params).id;
  const s = new URL(req.url).searchParams.get("s") ?? "m";
  const size = isThumbSize(s) ? s : "m";
  try {
    const src = await withReadSnapshot((tx) => thumbnailSource(tx, actor, id));
    const tag = thumbnailTag(src, size);
    const headers = { etag: tag, "cache-control": "private, no-cache", "x-content-type-options": "nosniff" };
    if (req.headers.get("if-none-match") === tag) return new Response(null, { status: 304, headers });
    const bytes = await thumbnailBytes(src, size);
    if (!bytes) return Response.json({ error: { code: "not_found", message: "There's no preview of that file." } }, { status: 404 });
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-type": "image/webp", "content-disposition": "inline" } });
  } catch (e) {
    return errorResponse(e);
  }
}
