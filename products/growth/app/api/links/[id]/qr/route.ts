import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { qrAddress, qrFile, qrFormat, qrResponse } from "@/lib/links/qr";
import { getShortLink } from "@/lib/pages/links";
import { LINK_REFUSE } from "@/lib/pages/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The code encodes the link with `qr=1`, so an opening from it counts as a scan. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const view = await getShortLink(getDb(), id);
  if (!view) return Response.json({ error: LINK_REFUSE.notFound(id) }, { status: 404 });
  return qrResponse(await qrFile(qrAddress(view.shortAddress), qrFormat(new URL(req.url).searchParams.get("format")), view.link.code));
}
