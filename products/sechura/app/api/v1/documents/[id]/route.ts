import { authenticate } from "@/lib/api/gate";
import { problemOf, wireError } from "@/lib/api/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { readRenderedDocument } from "@/lib/documents/read";
import { attachment } from "@/lib/io/http";

export const dynamic = "force-dynamic";

/** Only if the caller can read everything in it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await authenticate(req);
  if (gate instanceof Response) return gate;
  const id = (await params).id;
  try {
    const d = await withReadSnapshot((tx) => readRenderedDocument(tx, gate.actor, id));
    return attachment(d.bytes, d.name, "application/pdf");
  } catch (e) {
    return problemOf(wireError(e), gate.headers);
  }
}
