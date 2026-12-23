/**
 * The page at `/quotes/<id>` as one HTML document that needs nothing from anywhere: the same elements,
 * words and class names, with the page's own stylesheet (`quote.module.css`) read in, so every class name
 * here must exist there. A string, because a route handler cannot render React to markup under Next. Every
 * piece of text is escaped. The logo is the only image, a `data:` URL, and a content security policy
 * refuses the network. The same quote prints the same bytes.
 */
import { readFileSync } from "node:fs";
import { sniffImageType as sniffSharedImageType } from "@codefox/shared/files/logo.ts";
import path from "node:path";
import type { RenderPage } from "@codefox/shared/render/client";
import { printAccentCss, type PrintBrand } from "@codefox/shared/render/brand";
import { formatCentimes } from "@/common/money";
import { formatDate } from "@/components/ui";
import { safeGet } from "@/modules/brand-kit/scrape";
import type { SignerBox } from "@/modules/integrations/corsac/client";
import type { QuoteSection } from "@/modules/settings/quote-layout";
import { documentStatus, quoteColumns, trimPercent, trimQuantity, type QuoteDocument } from "./quote-document";

export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What one render may take: the renderer refuses past these. */
export const QUOTE_RENDER = { timeoutMs: 30_000, maxPages: 100, maxBytes: 10 * 1024 * 1024 } as const;

/** Nothing from the network; images and fonts only as `data:`. */
const QUOTE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

interface QuotePrintStyles {
  tokens: string;
  sheet: string;
}

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
let styles: QuotePrintStyles | undefined;
export function quotePrintStyles(): QuotePrintStyles {
  return (styles ??= {
    tokens: ["packages/brand/dist/core.css", "packages/brand/dist/product-fennec.css", "packages/brand/css/den.css"].map(read).join("\n"),
    sheet: read("src/app/quotes/[quoteId]/quote.module.css"),
  });
}

/**
 * What the root layout and globals.css give the page and a bare document lacks: the faces (installed in
 * the renderer's image), the heading rule, zeroed margins, the print rules for `.quote-doc`, and the one
 * Tailwind utility the sheet wears.
 */
const BASE_CSS = `
:root { --font-heading: var(--brand-font-display), "Sora", sans-serif; --font-mono: var(--brand-font-mono), "Fragment Mono", monospace; }
*, ::before, ::after { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; background: var(--brand-fennec-surface-light); font-family: var(--brand-font-body), "Source Sans 3", sans-serif; }
h1, h2, h3, p, dl, dd { margin: 0; }
h1, h2, h3 { font-family: var(--font-heading); font-weight: 600; }
.quote-doc tr { break-inside: avoid; }
.quote-doc thead { display: table-header-group; }
.whitespace-pre-line { white-space: pre-line; }
.accept { position: relative; height: 150mm; break-before: page; }
.accept h2 { font-size: 20px; }
.accept p { margin-top: 4mm; max-width: 150mm; line-height: 1.5; }
.acceptBox { position: absolute; border-bottom: 1px solid var(--ink); }
.acceptBox span { position: absolute; top: 100%; left: 0; padding-top: 1.5mm; color: var(--soft); font-size: 11px; }
`;

/**
 * Where the acceptance page's boxes stand, in mm from the top left of what the page prints: drawn there,
 * and signed there.
 */
const ACCEPTANCE = {
  name: { left: 0, top: 50, width: 80, height: 10 },
  signature: { left: 0, top: 75, width: 80, height: 22 },
  date: { left: 95, top: 87, width: 45, height: 10 },
} as const;
const PAPER_MM = { A4: { w: 210, h: 297 }, Letter: { w: 215.9, h: 279.4 } } as const;
const MARGIN_MM = { top: 16, right: 16, bottom: 18, left: 16 } as const;

/** The same boxes as Corsac takes them: fractions of the last page. */
export function acceptanceBoxes(paper: PrintBrand["paper"], pages: number): SignerBox[] {
  const { w, h } = PAPER_MM[paper];
  return (["name", "signature", "date"] as const).map((type) => {
    const box = ACCEPTANCE[type];
    return { type, page: pages, x: (MARGIN_MM.left + box.left) / w, y: (MARGIN_MM.top + box.top) / h, w: box.width / w, h: box.height / h };
  });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface QuotePrintInput {
  toSign?: boolean;
  doc: QuoteDocument;
  brand: PrintBrand;
  t: Translate;
  styles: QuotePrintStyles;
}

export function quotePrintHtml({ doc, brand, t, styles, toSign = false }: QuotePrintInput): string {
  const { quote, taxLabel, sellerDetails, layout, context } = doc;
  const { rateOf, shows } = quoteColumns(doc);
  const money = (centimes: string) => esc(formatCentimes(centimes, quote.currency, { padCents: true }));
  const customer = context?.companyName ?? "—";
  const attention = [context?.contactFirst, context?.contactLast].filter(Boolean).join(" ");
  const status = documentStatus(quote.status);
  const number = quote.quoteNo !== null ? `${quote.quotePrefix}${quote.quoteNo}` : null;
  const p = (text: string, cls?: string) => `<p${cls ? ` class="${cls}"` : ""}>${esc(text)}</p>`;

  const seller = [
    brand.logo ? `<img class="logo" src="${esc(brand.logo)}" alt="${esc(t("logoAlt", { name: brand.name }))}">` : "",
    context?.brandName ? p(brand.name, "sellerName") : "",
    sellerDetails ? p(sellerDetails, "whitespace-pre-line") : "",
    context?.brandEmail ? p(context.brandEmail) : "",
  ].join("");

  const meta = [
    number !== null ? `<dt>${esc(t("number"))}</dt><dd>${esc(number)}</dd>` : "",
    `<dt>${esc(t("date"))}</dt><dd>${esc(quote.quoteDate ? formatDate(quote.quoteDate) : "—")}</dd>`,
    status ? `<dt>${esc(t("status"))}</dt><dd>${esc(status)}</dd>` : "",
  ].join("");

  const parties = [
    `<div><h2 class="label">${esc(t("for"))}</h2>${p(customer, "strong")}`,
    attention ? p(t("attention", { name: attention })) : "",
    context?.contactEmail ? p(context.contactEmail, "soft") : "",
    context?.companyLocation ? p(context.companyLocation, "soft") : "",
    `</div><div><h2 class="label">${esc(t("regarding"))}</h2>${p(quote.name, "strong")}`,
    context?.dealTitle ? p(context.dealTitle) : "",
    quote.priceListName ? p(t("pricedFrom", { list: quote.priceListName }), "soft") : "",
    `</div>`,
  ].join("");

  const lines = () => {
    if (quote.lines.length === 0) return `<p class="empty">${esc(t("noLines"))}</p>`;
    const cell = (on: boolean, text: string, tag = "td") => (on ? `<${tag}>${text}</${tag}>` : "");
    const head = [
      `<th>${esc(t("description"))}</th>`,
      cell(shows("quantity"), esc(t("quantity")), "th"),
      cell(shows("unitPrice"), esc(t("unitPrice")), "th"),
      cell(shows("discount"), esc(t("discountShort")), "th"),
      cell(shows("tax"), esc(taxLabel), "th"),
      `<th>${esc(t("amount"))}</th>`,
    ].join("");
    const rows = quote.lines
      .map((line) =>
        [
          `<tr><td>${esc(line.description)}${line.unit ? `<span class="unit"> / ${esc(line.unit)}</span>` : ""}</td>`,
          cell(shows("quantity"), esc(trimQuantity(line.quantity))),
          cell(shows("unitPrice"), money(line.unitPriceCentimes)),
          cell(shows("discount"), line.discountPct === "0.00" ? "—" : esc(`${trimPercent(line.discountPct)}%`)),
          cell(shows("tax"), esc(`${rateOf(line.taxPct)}%`)),
          `<td>${money(line.lineTotalCentimes)}</td></tr>`,
        ].join(""),
      )
      .join("");
    const row = (dt: string, dd: string, cls?: string) => `<div${cls ? ` class="${cls}"` : ""}><dt>${dt}</dt><dd>${dd}</dd></div>`;
    const totals = [
      row(esc(t("subtotal")), money(quote.subtotalCentimes)),
      quote.discountCentimes !== "0" ? row(esc(t("discount", { pct: trimPercent(quote.discountPct) })), `−${money(quote.discountCentimes)}`) : "",
      quote.taxCentimes !== "0"
        ? row(esc(t("net")), money(quote.totalCentimes)) + quote.taxes.map((tax) => row(esc(`${taxLabel} ${trimPercent(tax.pct)}%`), money(tax.taxCentimes))).join("")
        : "",
      row(esc(t("total")), money(quote.grandTotalCentimes), "grand"),
    ].join("");
    return `<div class="lines"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div><dl class="totals" data-totals="">${totals}</dl>`;
  };

  const section = (s: QuoteSection): string => {
    switch (s) {
      case "lines":
        return lines();
      case "notes":
        return quote.notes ? `<section class="notes"><h2 class="label">${esc(t("notes"))}</h2>${p(quote.notes)}</section>` : "";
      case "terms":
        return layout.terms ? `<section class="notes"><h2 class="label">${esc(t("terms"))}</h2>${p(layout.terms)}</section>` : "";
      case "signature": {
        const heading = context?.companyName ? t("accepted", { name: context.companyName }) : t("acceptedPlain");
        const sign = (k: string) => `<div><dt>${esc(t(k))}</dt><dd></dd></div>`;
        return `<section class="signature"><h2 class="label">${esc(heading)}</h2><dl>${sign("signName")}${sign("signSignature")}${sign("signDate")}</dl></section>`;
      }
    }
  };

  const acceptance = () => {
    const box = (key: keyof typeof ACCEPTANCE, label: string) => {
      const { left, top, width, height } = ACCEPTANCE[key];
      return `<div class="acceptBox" style="left:${left}mm;top:${top}mm;width:${width}mm;height:${height}mm"><span>${esc(t(label))}</span></div>`;
    };
    const quoteDate = quote.quoteDate ? formatDate(quote.quoteDate) : t("dateAbove");
    return [
      `<section class="accept"><h2>${esc(t("sign.heading", { number: number ?? "" }))}</h2>`,
      p(t("sign.accepts", { number: number ?? "", date: quoteDate, customer: context?.companyName ?? attention, total: formatCentimes(quote.grandTotalCentimes, quote.currency, { padCents: true }) })),
      box("name", "signName"), box("signature", "signSignature"), box("date", "signDate"),
      `</section>`,
    ].join("");
  };

  const title = number !== null ? `${t("title")} ${number}` : t("title");
  const foot = t("allAmounts", { currency: quote.currency, date: quote.quoteDate ? formatDate(quote.quoteDate) : t("dateAbove") });
  return [
    "<!doctype html>",
    `<html lang="en"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${QUOTE_CSP}">`,
    `<title>${esc(title)}</title>`,
    `<style>${styles.tokens}\n${printAccentCss(brand.accent)}\n${BASE_CSS}\n${styles.sheet}</style>`,
    `</head><body>`,
    `<main class="quote-doc sheet">`,
    `<header class="letterhead"><div class="seller" data-seller="">${seller}</div>`,
    `<div class="heading"><h1>${esc(t("title"))}</h1><dl class="meta">${meta}</dl></div></header>`,
    `<section class="parties">${parties}</section>`,
    layout.sections.filter((s) => !(toSign && s === "signature")).map(section).join(""),
    `<footer class="foot"><span>${esc(foot)}</span></footer>`,
    toSign ? acceptance() : "",
    `</main>`,
    `</body></html>`,
    "",
  ].join("\n");
}

/** The paper and page number, as globals.css's `@page` sets them for Print. */
export function quotePrintPage(brand: PrintBrand, styles: QuotePrintStyles): RenderPage {
  const style = `${styles.tokens}\n.f { box-sizing: border-box; width: 100%; padding: 0 16mm; text-align: right; color: color-mix(in srgb, var(--brand-fennec-ink-light) 62%, var(--brand-fennec-surface-light)); font-family: var(--brand-font-body), "Source Sans 3", sans-serif; font-size: 8pt; }`;
  return {
    size: brand.paper,
    margin: MARGIN_MM,
    header: "<span></span>",
    footer: `<style>${style}</style><div class="f"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
  };
}

/**
 * A heavier logo is not printed. It bounds a fetch from the brand's own link, not an upload, so it is
 * looser than the suite's upload default.
 */
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TIMEOUT_MS = 5_000;

/** From its first bytes, never the server's word. */
function sniffImageType(bytes: Uint8Array): string {
  return sniffSharedImageType(bytes) ?? "application/octet-stream";
}

/**
 * Fetched here because the renderer fetches nothing. Through the brand kit's `safeGet` (public addresses
 * only, every redirect checked), capped in size and time. Null for no link, a refused fetch or one over
 * the cap; the type is sniffed, so an SVG served as PNG is still SVG, and dropped.
 */
export async function fetchQuoteLogo(
  url: string | null | undefined,
  get: typeof safeGet = safeGet,
): Promise<{ bytes: Uint8Array; type: string } | null> {
  if (!url || !/^https:\/\//i.test(url)) return null;
  const res = await get(url, "image/png,image/jpeg,image/webp", LOGO_MAX_BYTES, {
    signal: AbortSignal.timeout(LOGO_TIMEOUT_MS),
    allowUrl: (u) => u.startsWith("https://"),
  });
  if (!res.ok || res.body.byteLength > LOGO_MAX_BYTES) return null;
  const bytes = new Uint8Array(res.body);
  return { bytes, type: sniffImageType(bytes) };
}

/** Letters, digits, dot, dash and underscore only. */
export function quotePdfFileName(doc: Pick<QuoteDocument, "quote">): string {
  const n = doc.quote.quoteNo !== null ? `${doc.quote.quotePrefix}${doc.quote.quoteNo}` : "";
  const safe = n.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe ? `quote-${safe}.pdf` : "quote.pdf";
}
