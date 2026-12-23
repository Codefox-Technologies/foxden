import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readCappedForm } from "@/lib/public/body";
import { imagePath, IMAGE_REFUSALS, MAX_IMAGE_BYTES, storeImage } from "@/lib/design/images";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A picture is read for what it is and drawn again before it is kept. Anyone who can use Growth may. */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const form = await readCappedForm(req, MAX_IMAGE_BYTES + 64 * 1024);
  if (!form) return Response.json({ error: IMAGE_REFUSALS.tooLarge }, { status: 413 });
  const file = form.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) return Response.json({ error: "Choose a picture to upload." }, { status: 400 });
  const done = await storeImage(getDb(), user, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name });
  if ("error" in done) return Response.json(done, { status: 400 });
  return Response.json({ id: done.id, src: imagePath(done.name), name: done.originalName, width: done.width, height: done.height }, { status: 201 });
}
