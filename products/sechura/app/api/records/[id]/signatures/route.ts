import { withReadSnapshot } from "@/lib/db/tx";
import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";
import { cancelSignature, listSignatures, sendForSignature } from "@/lib/signatures/requests";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };

/** GET → what was sent for signature from the record. `{ linked: false }` where there is nothing to draw. */
export async function GET(req: Request, { params }: Params) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    const recordId = (await params).id;
    const found = await withReadSnapshot((tx) => listSignatures(tx, actor, recordId));
    return Response.json(found ? { linked: true, ...found } : { linked: false }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, { params }: Params) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 64 * 1024);
  if (body instanceof Response) return body;
  try {
    return Response.json(await sendForSignature(actor, (await params).id, body));
  } catch (e) {
    return errorResponse(e);
  }
}

/** Answers where it stands now. */
export async function DELETE(req: Request, { params }: Params) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 4096);
  if (body instanceof Response) return body;
  try {
    return Response.json({ status: await cancelSignature(actor, (await params).id, (body as { id?: unknown } | null)?.id) });
  } catch (e) {
    return errorResponse(e);
  }
}
