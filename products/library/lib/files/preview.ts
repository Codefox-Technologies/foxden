import { parseCsv as parseSharedCsv } from "@codefox/shared/files/csv.ts";

/**
 * The pure halves of the file viewers (components/files/): HTML made safe to draw in a frame, and a CSV
 * read into rows. Kept here so the tests need no DOM.
 */

/** How much of a text file the preview reads before it offers the rest. */
export const TEXT_CAP = 256 * 1024;
/** How many rows of a CSV the table draws. */
export const CSV_ROWS = 500;

/**
 * What an uploaded HTML file's frame holds (components/files/HtmlView.tsx). The frame is `sandbox` with
 * nothing allowed, so it has an opaque origin (no cookies, no storage), no script, no forms, no popups
 * and no navigation of the page around it. This adds, first in the head, before anything of the file's:
 * a policy that loads nothing from anywhere (only the file's own styles and `data:` images and fonts),
 * so opening it tells no third party who read it; and `<base target="_blank">`, so a link asks for a
 * popup the sandbox refuses instead of navigating the frame somewhere that could pose as Library.
 */
export const FRAME_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'";
const GUARD = `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><base target="_blank">`;

export function framedHtml(html: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + GUARD + html.slice(head.index + head[0].length);
  const open = /<html(?:\s[^>]*)?>/i.exec(html);
  if (open) return html.slice(0, open.index + open[0].length) + `<head>${GUARD}</head>` + html.slice(open.index + open[0].length);
  // No head and no html: keep a doctype first (standards mode), then the guard, then the rest.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + GUARD + html.slice(at);
}

/**
 * RFC 4180 rows, through the suite's reader (`@codefox/shared/files/csv.ts`): quoted fields may hold the
 * separator, quotes (doubled) and line breaks. A blank line stays a row, so the table draws the file as it is.
 */
export function parseCsv(text: string, separator: "," | "\t" = ","): string[][] {
  return parseSharedCsv(text, { delimiter: separator, keepBlankRows: true });
}
