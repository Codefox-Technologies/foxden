import { errorResponse, sessionActor } from "@/lib/io/http";
import { signersOf } from "@/lib/signatures/requests";

export const dynamic = "force-dynamic";

/** `{ signers: null }`: their names are typed. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    return Response.json({ signers: await signersOf(actor, (await params).id) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
