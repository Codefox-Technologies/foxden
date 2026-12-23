import { parseCsv as parseSharedCsv } from "@codefox/shared/files/csv.ts";

/** The pure halves of the file viewers, kept here so the tests need no DOM. */

/** How much of a text file the preview reads before it offers the rest. */
export const TEXT_CAP = 256 * 1024;
/** How many rows of a CSV the table draws. */
export const CSV_ROWS = 500;

/**
 * An uploaded HTML file's frame is `sandbox` with nothing allowed. This goes first in the head: a policy
 * that loads nothing from anywhere, so opening the file tells no third party who read it; and `<base
 * target="_blank">`, so a link asks for a popup the sandbox refuses instead of navigating the frame
 * somewhere that could pose as Library.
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

/** A blank line stays a row, so the table draws the file as it is. */
export function parseCsv(text: string, separator: "," | "\t" = ","): string[][] {
  return parseSharedCsv(text, { delimiter: separator, keepBlankRows: true });
}
