import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { renderQuotePdf } from "@/modules/proposals/quote-pdf";
import type { Translate } from "@/modules/proposals/quote-print";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `renderQuotePdf`, which `download_quote_pdf` calls too; a refusal in the page's words. */
export async function GET(_req: Request, { params }: { params: Promise<{ quoteId: string }> }): Promise<Response> {
  await requireUser();
  const t = await getTranslations("quoteDocument");
  const { quoteId } = await params;
  const result = await renderQuotePdf(db, quoteId, t as unknown as Translate);
  if (!result.ok) {
    return new Response(t(`pdf.${result.key}`), { status: result.status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  return new Response(new Uint8Array(result.pdf), {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": attachmentDisposition(result.fileName),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
