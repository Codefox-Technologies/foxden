import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { PART_BYTES, putPart } from "@/lib/social/videos";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Read up to one byte past a part: a larger body is refused before it is read whole. */
async function bodyOf(req: Request, cap: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** A part sent again replaces itself, so a part whose answer was lost is simply sent again. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string; n: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id, n } = await params;
  if (Number(req.headers.get("content-length") ?? 0) > PART_BYTES) return Response.json({ error: `A part is at most ${PART_BYTES} bytes.` }, { status: 413 });
  const bytes = await bodyOf(req, PART_BYTES);
  if (!bytes) return Response.json({ error: `A part is at most ${PART_BYTES} bytes.` }, { status: 413 });
  const done = await putPart(getDb(), user, id, Number(n), bytes);
  if ("error" in done) return Response.json(done, { status: 400 });
  return Response.json(done);
}
