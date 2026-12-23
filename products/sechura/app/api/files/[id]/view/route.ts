import { readFile } from "@/lib/core/card/files";
import { signatureOf } from "@/lib/core/files/kinds";
import { withReadSnapshot } from "@/lib/db/tx";
import { errorResponse } from "@/lib/io/http";
import { fileReader, inline } from "@/lib/io/file-serve";

/**
 * The type comes from the bytes' own signature, never the declared type; anything without a preview is a 404.
 * The same access check as the download, on every request.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id;
  const actor = await fileReader(req, id, "view");
  if (actor instanceof Response) return actor;
  try {
    const f = await withReadSnapshot((tx) => readFile(tx, actor, id));
    const sig = signatureOf(f.bytes, f.contentType);
    if (!sig) return Response.json({ error: { code: "not_found", message: "There's no preview of that file." } }, { status: 404, headers: { "cache-control": "no-store" } });
    return inline(req, f.bytes, f.name, sig.type, sig.kind === "pdf");
  } catch (e) {
    return errorResponse(e);
  }
}
