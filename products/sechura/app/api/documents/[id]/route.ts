import { withReadSnapshot } from "@/lib/db/tx";
import { readRenderedDocument } from "@/lib/documents/read";
import { attachment, errorResponse, sessionActor } from "@/lib/io/http";

/** Only if the signed-in person can read everything in it; always a download. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const id = (await params).id;
  try {
    const d = await withReadSnapshot((tx) => readRenderedDocument(tx, actor, id));
    return attachment(d.bytes, d.name, "application/pdf");
  } catch (e) {
    return errorResponse(e);
  }
}
