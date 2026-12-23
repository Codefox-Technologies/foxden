import { attachFile, MAX_FILE_BYTES } from "@/lib/core/card/files";
import { thumbnailsAtUpload } from "@/lib/core/card/thumbs";
import { withCommandTx } from "@/lib/db/tx";
import { errorResponse, sessionActor } from "@/lib/io/http";

/**
 * `field` (a files field's key) puts the file in that field; `replaces` (a file id) makes it a new version of
 * the current file there.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const declared = Number(req.headers.get("content-length"));
  if (!req.headers.get("content-length") || !Number.isFinite(declared)) return new Response("Length required", { status: 411 });
  if (declared > MAX_FILE_BYTES + 64 * 1024) return Response.json({ error: { code: "payload_too_large", message: "That file is larger than 25 MB." } }, { status: 413 });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: { code: "validation", message: "Send the file as multipart form data." } }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: { code: "validation", message: "Choose a file to attach." } }, { status: 422 });
  if (file.size > MAX_FILE_BYTES) return Response.json({ error: { code: "payload_too_large", message: "That file is larger than 25 MB." } }, { status: 413 });
  const recordId = (await params).id;
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" && v ? v : undefined; };
  try {
    const upload = { name: file.name, contentType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
    const view = await withCommandTx((tx) => attachFile({ tx, actor, cause: "command" }, { recordId, upload, field: text("field"), replaces: text("replaces") }));
    await thumbnailsAtUpload(view, upload.bytes);
    return Response.json(view, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
