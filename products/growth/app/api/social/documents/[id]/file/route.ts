import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { DOCUMENT_REFUSE } from "@/lib/social/document-limits";
import { documentRow, documentStream } from "@/lib/social/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ID = /^sdc_[0-9A-Za-z]{16}$/;

/** A session only; served as an attachment that runs nothing. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const row = ID.test(id) ? await documentRow(getDb(), id) : null;
  if (!row) return Response.json({ error: DOCUMENT_REFUSE.notFound }, { status: 404 });
  return new Response(documentStream(row), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(row.bytes),
      "content-disposition": contentDisposition(`${row.name || "document"}.pdf`),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, no-store",
    },
  });
}
