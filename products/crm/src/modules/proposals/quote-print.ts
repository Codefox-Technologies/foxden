/**
 * A quote as the suite renderer prints it (packages/renderer, AGENTS.md "PDFs
 * and printed documents"): one HTML document that needs nothing from anywhere.
 *
 * It is the page at `/quotes/<id>` without its toolbar and its pencils: the
 * same rows (`loadQuoteDocument`), the same words (`quoteDocument` in the
 * message catalogue), the same elements in the same order, wearing the same
 * class names, and the page's own stylesheet (`quote.module.css`) read in as
 * it is, so a change to how a quote looks is made once. It is a string rather
 * than the page's JSX because a route handler cannot render React to markup
 * under Next (`react-dom/server` is refused in the server layer). Every class
 * name here must exist in the stylesheet.
 *
 * Every piece of text is escaped. The logo is the only image and arrives as a
 * `data:` URL (`fetchQuoteLogo`, then `resolvePrintBrand`); a content security
 * policy allowing nothing from the network heads the page, after the
 * renderer's own network and its browser's refusals. The output is a function
 * of its input alone: the same quote prints the same bytes.
 */
import { readFileSync } from "node:fs";
import { sniffImageType as sniffSharedImageType } from "@codefox/shared/files/logo.ts";
import path from "node:path";
import type { RenderPage } from "@codefox/shared/render/client";
import { printAccentCss, type PrintBrand } from "@codefox/shared/render/brand";
import { formatCentimes } from "@/common/money";
import { formatDate } from "@/components/ui";
import { safeGet } from "@/modules/brand-kit/scrape";
import type { QuoteSection } from "@/modules/settings/quote-layout";
import { documentStatus, quoteColumns, trimPercent, trimQuantity, type QuoteDocument } from "./quote-document";

export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What one render may take: a quote is a few pages, and the renderer refuses past these. */
export const QUOTE_RENDER = { timeoutMs: 30_000, maxPages: 100, maxBytes: 10 * 1024 * 1024 } as const;

/** The policy at the head of the page: nothing from the network, images and fonts only as `data:`. */
const QUOTE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** The tokens the stylesheet names (brand, Fennec's accent and neutrals, the chassis) and the stylesheet itself. */
interface QuotePrintStyles {
  tokens: string;
  sheet: string;
}

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
let styles: QuotePrintStyles | undefined;
/** Read once per process, from the files the page itself imports (globals.css, quote.module.css). */
export function quotePrintStyles(): QuotePrintStyles {
  return (styles ??= {
    tokens: ["packages/brand/dist/core.css", "packages/brand/dist/product-fennec.css", "packages/brand/css/den.css"].map(read).join("\n"),
    sheet: read("src/app/quotes/[quoteId]/quote.module.css"),
  });
}

/**
 * What the root layout and globals.css give the page and a bare document lacks:
 * the faces (installed in the renderer's image), the heading rule, margins
 * Tailwind's preflight zeroes, globals.css's print rules for `.quote-doc`, and
 * the one Tailwind utility the sheet wears (the seller's lines).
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
`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface QuotePrintInput {
  doc: QuoteDocument;
  brand: PrintBrand;
  t: Translate;
  styles: QuotePrintStyles;
}

/** The quote's page, as the renderer prints it. */
export function quotePrintHtml({ doc, brand, t, styles }: QuotePrintInput): string {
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
    layout.sections.map(section).join(""),
    `<footer class="foot"><span>${esc(foot)}</span></footer>`,
    `</main>`,
    `</body></html>`,
    "",
  ].join("\n");
}

/** The paper and the page number on every page, as globals.css's `@page` sets them for Print, in the sheet's soft ink. */
export function quotePrintPage(brand: PrintBrand, styles: QuotePrintStyles): RenderPage {
  const style = `${styles.tokens}\n.f { box-sizing: border-box; width: 100%; padding: 0 16mm; text-align: right; color: color-mix(in srgb, var(--brand-fennec-ink-light) 62%, var(--brand-fennec-surface-light)); font-family: var(--brand-font-body), "Source Sans 3", sans-serif; font-size: 8pt; }`;
  return {
    size: brand.paper,
    margin: { top: 16, right: 16, bottom: 18, left: 16 },
    header: "<span></span>",
    footer: `<style>${style}</style><div class="f"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
  };
}

/**
 * A logo at most this heavy is written in; a heavier one prints no logo. A cap on a fetch from the brand's own
 * https link, not on an upload, so it is looser than the suite's upload default (`LOGO_MAX_BYTES` in
 * `@codefox/shared/files/logo.ts`): it only bounds what this server reads.
 */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TIMEOUT_MS = 5_000;

/**
 * The image's real type from its first bytes: PNG, JPEG or WebP, else what it is not. Never the server's word.
 * The suite's one sniff (`@codefox/shared/files/logo.ts`).
 */
export function sniffImageType(bytes: Uint8Array): string {
  return sniffSharedImageType(bytes) ?? "application/octet-stream";
}

/**
 * The brand's logo (`brands.logoUrl`, an https link) fetched on the server, for
 * `resolvePrintBrand` to write in or drop: the renderer fetches nothing. Through
 * the brand kit's `safeGet` (public addresses only, every redirect checked),
 * capped in size and time. Null for no link, a refused fetch or one over the cap;
 * the type is sniffed, so an SVG served as PNG is still SVG, and dropped.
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

/** A download name from the quote's number: letters, digits, dot, dash and underscore only. */
export function quotePdfFileName(doc: Pick<QuoteDocument, "quote">): string {
  const n = doc.quote.quoteNo !== null ? `${doc.quote.quotePrefix}${doc.quote.quoteNo}` : "";
  const safe = n.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return safe ? `quote-${safe}.pdf` : "quote.pdf";
}
