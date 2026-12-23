import { errorResponse, sessionActor } from "@/lib/io/http";
import { signatureForm, signatureTemplates } from "@/lib/signatures/requests";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    const recordId = (await params).id;
    const template = new URL(req.url).searchParams.get("id");
    return Response.json(template ? { form: await signatureForm(actor, recordId, template) } : { templates: await signatureTemplates(actor, recordId) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
