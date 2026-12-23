import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { getForm, shareOf } from "@/lib/forms/forms";
import { FORM_REFUSE } from "@/lib/forms/words";
import { qrFile, qrFormat, qrResponse } from "@/lib/links/qr";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** It encodes the form's hosted address; a Pampas form has none here. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const form = await getForm(getDb(), id);
  if (!form || form.kind !== "growth") return Response.json({ error: FORM_REFUSE.notFound }, { status: 404 });
  return qrResponse(await qrFile(shareOf(form).link, qrFormat(new URL(req.url).searchParams.get("format")), form.name));
}
