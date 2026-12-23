import { attachment, errorResponse, sessionActor } from "@/lib/io/http";
import { signedCopy } from "@/lib/signatures/requests";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; signature: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    const { id, signature } = await params;
    const { title, bytes } = await signedCopy(actor, id, signature);
    return attachment(Buffer.from(bytes), `${title.replace(/[\\/:*?"<>|\s]+/g, " ").trim()} (signed).pdf`, "application/pdf");
  } catch (e) {
    return errorResponse(e);
  }
}
