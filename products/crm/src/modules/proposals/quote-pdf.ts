import { renderPdf, RendererUnreachable, type RenderRefusal } from "@codefox/shared/render/client";
import { resolvePrintBrand } from "@codefox/shared/render/brand";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { loadQuoteDocument } from "./quote-document";
import {
  QUOTE_RENDER,
  fetchQuoteLogo,
  quotePdfFileName,
  quotePrintHtml,
  quotePrintPage,
  quotePrintStyles,
  type Translate,
} from "./quote-print";

/**
 * One quote as a PDF, printed by the suite's renderer: what `/quotes/<id>/pdf` sends and what the
 * `download_quote_pdf` MCP tool returns. A refusal names the `quoteDocument.pdf.<key>` sentence and the
 * HTTP status the route answers with.
 */
export type QuotePdf =
  | { ok: true; pdf: Uint8Array; fileName: string }
  | { ok: false; status: number; key: string };

const REFUSAL_KEY: Record<RenderRefusal, string> = {
  deadline: "deadline",
  "out-of-memory": "tooHeavy",
  crashed: "crashed",
  "too-many-pages": "tooManyPages",
  "too-large": "tooHeavy",
  refused: "refused",
};

export async function renderQuotePdf(db: DbOrTx, quoteId: string, t: Translate): Promise<QuotePdf> {
  const url = env().FENNEC_RENDERER_URL?.replace(/\/+$/, "");
  if (!url) return { ok: false, status: 503, key: "off" };
  const doc = await loadQuoteDocument(db, quoteId);
  if (!doc) return { ok: false, status: 404, key: "notFound" };

  const name = doc.context?.brandName ?? "";
  const brand = resolvePrintBrand({ brandName: name, organisationName: name, logo: await fetchQuoteLogo(doc.context?.brandLogo) });
  const styles = quotePrintStyles();
  const html = quotePrintHtml({ doc, brand, t, styles });

  try {
    const answer = await renderPdf(url, { html, page: quotePrintPage(brand, styles), timeoutMs: QUOTE_RENDER.timeoutMs, maxPages: QUOTE_RENDER.maxPages }, { maxBytes: QUOTE_RENDER.maxBytes });
    if (!answer.ok) return { ok: false, status: 422, key: REFUSAL_KEY[answer.error] };
    return { ok: true, pdf: new Uint8Array(answer.pdf), fileName: quotePdfFileName(doc) };
  } catch (err) {
    if (err instanceof RendererUnreachable) {
      console.error(`quote pdf: ${err.message}`);
      return { ok: false, status: 503, key: "unreachable" };
    }
    throw err;
  }
}
