/**
 * The one branded layout every transactional email wears. Sending is `email/resend.ts`, escaping is
 * `email/html.ts`; this is the HTML around the words: outer table, header (mark, name, descriptor), a card with the
 * heading, the body slot and at most one primary button, then the footer and an optional hidden preheader.
 *
 * Mail-client rules, which is why it looks like 2009: tables for structure, every style inline, no CSS
 * variables, no external CSS (the one `<style>` block is a progressive mobile tweak, and a client that drops it
 * still renders the inline layout), no web fonts, no SVG (Gmail strips it).
 *
 * Whose brand a mail wears follows the print rule (`render/brand.ts`, AGENTS.md): the organisation's own fields
 * where a product has them (`resolveEmailBrand`), else the product's look (`productEmailBrand`). The Codefox
 * house brand is never a fallback on a customer's mail; a machine-family product (Admin, Pulse) wears the
 * parent look because that is the product's own.
 *
 * The attribution is one device, `byline`: "Sent with Corsac Sign, by Codefox", the word Codefox in the parent
 * orange, the only place that orange appears on a product's mail. A mail that speaks for a customer to their
 * own customers (a partner invitation, a white-labelled install) leaves it out.
 *
 * Plain TypeScript string building, dependency-free. Text passed as `title`, `footer` and button labels is
 * escaped here; `bodyHtml` and `footerHtml` are trusted markup the caller built with `escapeHtml`.
 * A product never writes its own outer email table. A mail made of
 * paragraphs, a code, a list and a button is `composeEmail` (`email/compose.ts`), which returns the text part
 * with the HTML so the two cannot disagree; reach for `emailShell` only for a body with its own markup.
 */
import { escapeHtml } from "./html.ts";
import { DEN, MACHINE, PRODUCT_ACCENTS, type AccentProduct } from "./brand-tokens.ts";

export const FONT_BODY = "'Source Sans 3',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
export const FONT_DISPLAY = "Sora,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
export const FONT_MONO = "'Fragment Mono',ui-monospace,Menlo,Consolas,monospace";

/** Everything the shell paints, already resolved: no lookup left to do while rendering. */
export interface EmailBrand {
  /** The name in the header, as the organisation or product speaks it. Escaped. */
  name: string;
  /** A second header word (the product, the layer). Escaped. */
  descriptor?: string;
  /** An absolute https URL, shown on a white chip: it is an arbitrary image and the ground may be ink. */
  logoUrl?: string | null;
  /** A small product mark, shown bare beside the name (an absolute https PNG: Gmail strips SVG). */
  markUrl?: string | null;
  /** The mark's alt text; empty by default, because the name beside it already says it. */
  markAlt?: string;
  /** Outside the card. */
  ground: string;
  /** The card. */
  surface: string;
  /** Text on the card. */
  ink: string;
  muted: string;
  faint: string;
  /** The card's rule and edge. */
  border: string;
  /** The primary button's fill, and the text on it (measured for contrast by whoever supplies them). */
  accent: string;
  onAccent: string;
  /** Links on the card. */
  link: string;
  /** The header name, on the ground. */
  eyebrow: string;
  /** Footer text, on the ground. */
  footerInk: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** `#rrggbb` mixed toward `b` by `t` (0 is all `a`). Used only to derive greys and cuts, never to invent a hue. */
export function mixHex(a: string, b: string, t: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return (
    "#" +
    [0, 1, 2]
      .map((i) => Math.round(channel(a, i) * (1 - t) + channel(b, i) * t).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function luminance(hex: string): number {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(0) + 0.7152 * lin(1) + 0.0722 * lin(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The better of white and the den ink under a fill. */
export function readableOn(fill: string): string {
  return contrast(fill, DEN.surface) >= contrast(fill, DEN.ink) ? DEN.surface : DEN.ink;
}

/** The den greys on a white card, shared by both looks. */
const CARD_GREYS = {
  surface: DEN.surface,
  ink: DEN.ink,
  muted: DEN.muted,
  faint: mixHex(DEN.ink, DEN.surface, 0.36),
  border: DEN.border,
} as const;

const PAPER_PRODUCTS: ReadonlySet<string> = new Set(["library", "pampas", "communications"]);

/**
 * A product's own look. `look: "ink"` is the fleet card (an ink wrapper, mono-caps header in the accent's dark
 * cut, a white card); `"paper"` puts the same card on den paper. `machine` is the parent look Admin and Pulse wear.
 */
export function productEmailBrand(
  product: AccentProduct | "machine",
  opts: { name: string; descriptor?: string; look?: "ink" | "paper" },
): EmailBrand {
  const accent =
    product === "machine"
      ? { light: MACHINE.accent, dark: MACHINE.accent, ink: MACHINE.accentInk, fill: MACHINE.accent }
      : PRODUCT_ACCENTS[product];
  const ink = (opts.look ?? (PAPER_PRODUCTS.has(product) ? "paper" : "ink")) === "ink";
  return {
    name: opts.name,
    ...(opts.descriptor ? { descriptor: opts.descriptor } : {}),
    ...CARD_GREYS,
    ground: ink ? MACHINE.ink : DEN.ground,
    accent: accent.fill,
    onAccent: product === "machine" ? MACHINE.ink : DEN.surface,
    link: accent.ink,
    eyebrow: ink ? accent.dark : accent.ink,
    footerInk: ink ? mixHex(MACHINE.foreground, MACHINE.ink, 0.45) : DEN.muted,
  };
}

/** The organisation's fields as a product stored them; null or blank is "not set". */
export interface OrgEmailFields {
  name?: string | null;
  /** `#rrggbb`; anything else is dropped (it is interpolated into inline styles). */
  accent?: string | null;
  /** Text on the accent, when the product already measured it. Else the better of white and den ink. */
  onAccent?: string | null;
  logoUrl?: string | null;
}

/** The organisation's brand over the product's, field by field. The name falls back to the product's. */
export function resolveEmailBrand(org: OrgEmailFields | null | undefined, product: EmailBrand): EmailBrand {
  if (!org) return product;
  const accent = org.accent?.trim() ?? "";
  const own = HEX.test(accent);
  const onAccent = org.onAccent?.trim() ?? "";
  return {
    ...product,
    name: org.name?.replace(/\s+/g, " ").trim() || product.name,
    ...(own
      ? { accent, onAccent: HEX.test(onAccent) ? onAccent : readableOn(accent), link: mixHex(accent, DEN.ink, 0.4) }
      : {}),
    ...(org.logoUrl ? { logoUrl: org.logoUrl } : {}),
  };
}

/** The words that lead the link spelled out under a button, for a client that does not draw the button. */
export const LINK_FALLBACK = "If the button does not work, paste this address into your browser:";

export interface EmailAction {
  url: string;
  label: string;
  /** When set, a line under the button repeats the link as text, led by these words (`LINK_FALLBACK`). */
  fallbackLabel?: string;
}

/** A footer line that carries a link: "Questions? help@acme.example", "Stop these reminders". */
export interface EmailFooterLink {
  /** Plain words before the link. */
  lead?: string;
  label: string;
  /** An https or mailto address. */
  url: string;
}

export type EmailFooterLine = string | EmailFooterLink;

/** A footer line as plain words: a web link is spelled out, a mail address already is one. */
export function footerLineText(line: EmailFooterLine): string {
  if (typeof line === "string") return line;
  const lead = line.lead ? `${line.lead} ` : "";
  return /^https?:/i.test(line.url) && line.url !== line.label ? `${lead}${line.label}: ${line.url}` : `${lead}${line.label}`;
}

export interface EmailShellInput {
  brand: EmailBrand;
  /** The inbox preview line; hidden in the body. */
  preheader?: string;
  /** The heading and the document title. Plain text. */
  title: string;
  /** Trusted markup: paragraphs from `emailParagraph`, a code from `emailCode`, whatever the product builds. */
  bodyHtml: string;
  action?: EmailAction;
  /** Footer lines, one paragraph each: plain text, or a line with a link. */
  footer?: readonly EmailFooterLine[];
  /** Footer markup after those lines (a link), trusted. */
  footerHtml?: string;
  /** The product's name, for the last footer line: "Sent with <product>, by Codefox". Omit on a customer's own mail. */
  byline?: string;
  /** The card's width in pixels. 560 unless a body needs room (a transcript). */
  width?: number;
  /** Heading size in px, 20 unless the title is the subject of the mail (a meeting's name). */
  titleSize?: number;
}

/** A paragraph of plain text (escaped). */
export function emailParagraph(brand: EmailBrand, value: string): string {
  return emailParagraphHtml(brand, escapeHtml(value));
}

/** A paragraph of trusted markup. */
export function emailParagraphHtml(brand: EmailBrand, html: string): string {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.55;color:${brand.ink};word-break:break-word;">${html}</p>`;
}

/** A monospace block for a code or a temporary password (escaped). */
export function emailCode(brand: EmailBrand, value: string): string {
  return `<p style="margin:0 0 12px;background:${DEN.ground};border-radius:8px;padding:12px 16px;text-align:center;font-family:${FONT_MONO};font-size:20px;font-weight:700;letter-spacing:0.12em;color:${brand.ink}">${escapeHtml(value)}</p>`;
}

/**
 * The primary button. `compact` is the smaller one a body uses beside its own heading.
 *
 * Its size comes from the link's border, not its padding: Outlook's Word engine drops padding on a link and
 * keeps a border, so the button is the same size and the whole of it is the link in every client. The cell's
 * `bgcolor` is the fill for a client that drops the link's background.
 */
export function emailButton(brand: EmailBrand, a: { url: string; label: string }, opts: { compact?: boolean } = {}): string {
  const border = opts.compact ? "8px 16px" : "11px 20px";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${brand.accent}" style="background:${brand.accent};border-radius:8px"><a href="${escapeHtml(a.url)}" style="display:inline-block;background:${brand.accent};border-style:solid;border-color:${brand.accent};border-width:${border};border-radius:8px;color:${brand.onAccent};font-family:${FONT_BODY};font-size:${opts.compact ? 13 : 14}px;font-weight:600;line-height:1.2;text-decoration:none">${escapeHtml(a.label)}</a></td></tr></table>`;
}

/** An inline link in the brand's link colour. `labelHtml` is trusted markup. */
export function emailLink(brand: EmailBrand, url: string, labelHtml: string): string {
  return `<a href="${escapeHtml(url)}" style="color:${brand.link};text-decoration:underline">${labelHtml}</a>`;
}

/** Somebody else's words, set apart and kept as typed, line breaks and all (escaped). */
export function emailQuote(brand: EmailBrand, value: string): string {
  return `<div style="margin:0 0 12px;padding:12px 16px;background:${DEN.ground};border-left:3px solid ${brand.border};border-radius:0 8px 8px 0;font-size:14px;line-height:1.55;color:${brand.muted};white-space:pre-wrap;word-break:break-word">${escapeHtml(value)}</div>`;
}

/** Label and value pairs, one to a line. A value is plain text, or a link when the row has an address. */
export function emailRows(brand: EmailBrand, rows: ReadonlyArray<readonly [label: string, value: string, href?: string]>): string {
  const body = rows
    .map(
      ([label, value, href]) =>
        `<tr><td style="padding:7px 16px 7px 0;font-size:12px;line-height:1.5;color:${brand.muted};white-space:nowrap;vertical-align:top;border-bottom:1px solid ${brand.border}">${escapeHtml(label)}</td><td style="padding:7px 0;font-size:14px;line-height:1.5;color:${brand.ink};word-break:break-word;border-bottom:1px solid ${brand.border}">${href ? emailLink(brand, href, escapeHtml(value)) : escapeHtml(value)}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 12px">${body}</table>`;
}

/** A short list of plain lines (escaped). */
export function emailList(brand: EmailBrand, items: readonly string[]): string {
  return `<ul style="margin:0 0 12px;padding-left:20px;font-size:14px;line-height:1.55;color:${brand.ink}">${items.map((item) => `<li style="margin:2px 0">${escapeHtml(item)}</li>`).join("")}</ul>`;
}

/** A small heading inside the card, over a group of lines (escaped). */
export function emailHeading(brand: EmailBrand, value: string): string {
  return `<h2 style="margin:18px 0 6px;font-family:${FONT_DISPLAY};font-size:15px;font-weight:600;line-height:1.3;color:${brand.ink}">${escapeHtml(value)}</h2>`;
}

/** Small print on the card: when a link stops working, who can see what (escaped). */
export function emailNote(brand: EmailBrand, value: string): string {
  return `<p style="margin:0 0 12px;font-size:13px;line-height:1.55;color:${brand.muted};word-break:break-word">${escapeHtml(value)}</p>`;
}

/** "Sent with Corsac Sign, by Codefox" as plain words, for a text part. */
export function bylineText(product: string): string {
  return `Sent with ${product}, by Codefox`;
}

/**
 * The attribution line. "Codefox" is the parent orange on an ink ground and its darker cut on paper, where
 * the orange itself is too light to read.
 */
function bylineHtml(brand: EmailBrand, product: string): string {
  const orange = luminance(brand.ground) < 0.2 ? MACHINE.accent : MACHINE.accentInk;
  return `<p style="margin:8px 0 0;font-size:12px;line-height:1.5;color:${brand.footerInk}">Sent with ${escapeHtml(product)}, by <b style="font-family:${FONT_DISPLAY};font-weight:600;color:${orange}">Codefox</b></p>`;
}

function header(brand: EmailBrand): string {
  const chip = brand.logoUrl
    ? `<span style="display:inline-block;background:${DEN.surface};border-radius:6px;padding:6px 10px;vertical-align:middle;margin-right:10px"><img src="${escapeHtml(brand.logoUrl)}" height="32" alt="${escapeHtml(brand.name)}" style="display:block;height:32px;width:auto;max-width:180px"></span>`
    : "";
  const mark =
    !chip && brand.markUrl
      ? `<img src="${escapeHtml(brand.markUrl)}" width="18" height="18" alt="${escapeHtml(brand.markAlt ?? "")}" style="vertical-align:middle;margin-right:8px">`
      : "";
  const name = `<span style="font-family:${FONT_MONO};font-size:12px;font-weight:400;letter-spacing:0.2em;text-transform:uppercase;color:${brand.eyebrow};vertical-align:middle">${escapeHtml(brand.name)}${brand.descriptor ? ` &middot; ${escapeHtml(brand.descriptor)}` : ""}</span>`;
  return chip + mark + name;
}

/** The whole document. */
export function emailShell(i: EmailShellInput): string {
  const { brand } = i;
  const width = i.width ?? 560;
  // The inbox preview line. Hidden, and nothing else: no run of invisible characters after it to push the
  // body out of the preview, because a filter reads those as text being hidden from it.
  const preheader = i.preheader?.trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(i.preheader.trim())}</div>\n  `
    : "";
  const action = i.action
    ? `<div style="margin:20px 0 0">${emailButton(brand, i.action)}</div>` +
      (i.action.fallbackLabel
        ? `\n              <p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:${brand.faint};word-break:break-all;">${escapeHtml(i.action.fallbackLabel)} ${emailLink(brand, i.action.url, escapeHtml(i.action.url))}</p>`
        : "")
    : "";
  const footer = (i.footer ?? [])
    .map((line) => {
      const words =
        typeof line === "string"
          ? escapeHtml(line)
          : `${line.lead ? `${escapeHtml(line.lead)} ` : ""}<a href="${escapeHtml(line.url)}" style="color:${brand.footerInk};text-decoration:underline">${escapeHtml(line.label)}</a>`;
      return `<p style="margin:0 0 6px;font-size:12px;line-height:1.5;color:${brand.footerInk}">${words}</p>`;
    })
    .join("\n              ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${escapeHtml(i.title)}</title>
<style>@media (max-width:520px){.fx-card{padding:24px 20px !important}}</style>
</head>
<body style="margin:0;padding:0;background:${brand.ground};color:${brand.ink};font-family:${FONT_BODY};-webkit-text-size-adjust:100%">
  ${preheader}<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${brand.ground}">
    <tr>
      <td align="center" style="padding:32px 12px">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${width}" style="max-width:${width}px;width:100%">
          <tr>
            <td style="padding:0 4px 14px">${header(brand)}</td>
          </tr>
          <tr>
            <td class="fx-card" style="background:${brand.surface};border:1px solid ${brand.border};border-radius:12px;padding:30px 34px 26px">
              <h1 style="margin:0 0 16px;font-family:${FONT_DISPLAY};font-size:${i.titleSize ?? 20}px;font-weight:600;letter-spacing:-0.01em;line-height:1.3;color:${brand.ink}">${escapeHtml(i.title)}</h1>
              ${i.bodyHtml}
              ${action}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 4px 0">
              ${footer}${i.footerHtml ?? ""}${i.byline ? bylineHtml(brand, i.byline) : ""}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
