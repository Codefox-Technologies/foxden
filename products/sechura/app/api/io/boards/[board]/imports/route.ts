import { errorResponse, sessionActor } from "@/lib/io/http";
import { uploadImport } from "@/lib/io/import";
import { MAX_UPLOAD_BYTES } from "@/lib/io/sheet";

export async function POST(req: Request, { params }: { params: Promise<{ board: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const declared = Number(req.headers.get("content-length"));
  if (!req.headers.get("content-length") || !Number.isFinite(declared)) return new Response("Length required", { status: 411 });
  if (declared > MAX_UPLOAD_BYTES + 64 * 1024) return Response.json({ error: { code: "payload_too_large", message: "That file is larger than 20 MB." } }, { status: 413 });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: { code: "validation", message: "Send the file as multipart form data." } }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: { code: "validation", message: "Choose a file to import." } }, { status: 422 });
  const key = form.get("idempotencyKey");
  try {
    const view = await uploadImport(actor, {
      board: (await params).board, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()),
      idempotencyKey: typeof key === "string" && key ? key : undefined,
    });
    return Response.json(view, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
