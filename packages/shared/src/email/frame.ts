/**
 * The bare layout for mail whose body a customer designed. The preview line is one hidden element with no run of
 * invisible characters after it: a filter reads those as hidden text. The Outlook-only wrapper is there because
 * Word's engine ignores `max-width`. A client may drop the `<style>` block, so the inline layout must read well
 * without it.
 * The caller's rows are trusted markup it built with `escapeHtml`; the title and preview line are escaped here.
 * Dependency-free.
 */
import { escapeHtml } from "./html.ts";

interface EmailFrameInput {
  /** The document's title (some clients show it). Plain text. */
  title: string;
  /** The inbox preview line; hidden in the body. Plain text. */
  preheader?: string;
  /** The page behind the column, filled edge to edge. `#rrggbb`. */
  ground: string;
  /** The text colour a client starts from, before a row sets its own. `#rrggbb`. */
  ink: string;
  /** The column's width in pixels; it narrows to fit a phone. */
  width: number;
  /** Trusted markup: the column's rows, each a `<tr>`. */
  rowsHtml: string;
  /** Progressive CSS for the one `<style>` block. A client that drops it still renders the inline layout. */
  style?: string;
  /**
   * The mail's `style` has a `prefers-color-scheme: dark` rule: the head says so, and a client that honours it uses
   * those colours instead of inverting the light ones.
   */
  dark?: boolean;
  /** The language the words are in; `en` by default. */
  lang?: string;
  /** A class on the body and the outer table, for the caller's `style` to recolour the ground (a dark scheme). */
  groundClass?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;
const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
const CLASS = /^[a-z][a-z0-9-]*$/i;

/** One hidden element, or nothing for a blank line. */
export function preheaderHtml(preheader: string | undefined): string {
  return preheader?.trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(preheader.trim())}</div>\n  `
    : "";
}

export function emailFrame(i: EmailFrameInput): string {
  if (!HEX.test(i.ground) || !HEX.test(i.ink)) throw new Error("emailFrame: ground and ink are #rrggbb");
  if (!Number.isInteger(i.width) || i.width < 320 || i.width > 800) throw new Error("emailFrame: width is 320 to 800 pixels");
  const lang = i.lang && LANG.test(i.lang) ? i.lang : "en";
  const groundClass = i.groundClass && CLASS.test(i.groundClass) ? ` class="${i.groundClass}"` : "";
  // CSS has no use for "<": without it, nothing the caller passed can close the block early or open a tag.
  const style = (i.style ?? "").replace(/</g, "");
  const scheme = i.dark ? "light dark" : "light";
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="${scheme}">
<meta name="supported-color-schemes" content="${scheme}">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${escapeHtml(i.title)}</title>
${style ? `<style>${style}</style>\n` : ""}</head>
<body${groundClass} style="margin:0;padding:0;background:${i.ground};color:${i.ink};-webkit-text-size-adjust:100%">
  ${preheaderHtml(i.preheader)}<table role="presentation"${groundClass} cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${i.ground}" style="background:${i.ground}">
    <tr>
      <td align="center" style="padding:28px 12px">
        <!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${i.width}"><tr><td><![endif]-->
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${i.width}" style="max-width:${i.width}px;width:100%">
          ${i.rowsHtml}
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}
