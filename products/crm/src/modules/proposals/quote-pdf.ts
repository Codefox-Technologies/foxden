import { renderPdf, RendererUnreachable, type RenderRefusal } from "@codefox/shared/render/client";
import { resolvePrintBrand } from "@codefox/shared/render/brand";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { fetchCompanyLogo, quoteLook } from "./quote-brand";
import { loadQuoteDocument } from "./quote-document";
import type { SignerBox } from "@/modules/integrations/corsac/client";
import {
  QUOTE_RENDER,
  acceptanceBoxes,
  fetchQuoteLogo,
  quotePdfFileName,
  quotePrintHtml,
  quotePrintPage,
  quotePrintStyles,
  type Translate,
} from "./quote-print";

/** A refusal names the `quoteDocument.pdf.<key>` sentence and the HTTP status the route answers with. */
type QuotePdf =
  | { ok: true; pdf: Uint8Array; fileName: string; /** Where the customer signs, on a copy printed `toSign`; else none. */ boxes: SignerBox[] }
  | { ok: false; status: number; key: string };

const REFUSAL_KEY: Record<RenderRefusal, string> = {
  deadline: "deadline",
  "out-of-memory": "tooHeavy",
  crashed: "crashed",
  "too-many-pages": "tooManyPages",
  "too-large": "tooHeavy",
  refused: "refused",
};

/**
 * `asSent`: the copy that goes out with the mail, which is no draft, though the row is one until the mail
 * is taken. `toSign`: that copy ending in its acceptance page, and where the customer's boxes are on it.
 */
export async function renderQuotePdf(db: DbOrTx, quoteId: string, t: Translate, opts: { asSent?: boolean; toSign?: boolean } = {}): Promise<QuotePdf> {
  const url = env().FENNEC_RENDERER_URL?.replace(/\/+$/, "");
  if (!url) return { ok: false, status: 503, key: "off" };
  const doc = await loadQuoteDocument(db, quoteId);
  if (!doc) return { ok: false, status: 404, key: "notFound" };
  if (opts.asSent || opts.toSign) doc.quote.status = "sent";

  // The seller's brand over the company's from Admin.
  const look = await quoteLook(db, doc.context);
  const name = look.name ?? "";
  const logo = look.sellerLogoUrl ? await fetchQuoteLogo(look.sellerLogoUrl) : look.companyLogoUrl ? await fetchCompanyLogo(look.companyLogoUrl) : null;
  const brand = resolvePrintBrand({ brandName: name, organisationName: name, logo, accent: look.accent, paper: look.paper });
  const styles = quotePrintStyles();
  const html = quotePrintHtml({ doc, brand, t, styles, toSign: opts.toSign });

  try {
    const answer = await renderPdf(url, { html, page: quotePrintPage(brand, styles), timeoutMs: QUOTE_RENDER.timeoutMs, maxPages: QUOTE_RENDER.maxPages }, { maxBytes: QUOTE_RENDER.maxBytes });
    if (!answer.ok) return { ok: false, status: 422, key: REFUSAL_KEY[answer.error] };
    return { ok: true, pdf: new Uint8Array(answer.pdf), fileName: quotePdfFileName(doc), boxes: opts.toSign ? acceptanceBoxes(brand.paper, answer.pages) : [] };
  } catch (err) {
    if (err instanceof RendererUnreachable) {
      console.error(`quote pdf: ${err.message}`);
      return { ok: false, status: 503, key: "unreachable" };
    }
    throw err;
  }
}
