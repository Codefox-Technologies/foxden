/**
 * What every mail carries besides its words. Both wire drivers call `finishMail`; a product decides none of this.
 * - A text part, always: an HTML-only mail scores as bulk.
 * - A subject on one line: a line break ends the header, so a name typed into a public form could become a `Bcc`.
 * - `Auto-Submitted` (RFC 3834) and `X-Auto-Response-Suppress`, so two machines never mail each other in a loop.
 * Not on a mail a person wrote (`byPerson`): its sender wants the out-of-office reply.
 * - `List-Unsubscribe` on mail a person can turn off, with the one-click pair (RFC 8058) only where the address
 * takes a POST.
 * Dependency-free: a CommonJS build and a worker take it.
 */

import { isEmailAddress } from "./address.ts";

/** Mail clients show about 60 characters; this is only the hard stop. */
export const MAX_SUBJECT = 200;

/** One printable line for a mail header: line breaks become a space, other control characters go. */
export function subjectLine(value: string, max: number = MAX_SUBJECT): string {
  return String(value)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** The characters RFC 5322 lets a display name carry only inside quotes. */
const NEEDS_QUOTES = /[()[\]:;@,.]/;

/**
 * Safe whatever the name is: a quote, an angle bracket or a line break in it cannot close the name early or start
 * another header. A blank name gives the bare address.
 */
export function formatSender(name: string | null | undefined, address: string): string {
  const clean = subjectLine(name ?? "", 120).replace(/["\\<>]/g, "").trim();
  if (!clean) return address;
  return `${NEEDS_QUOTES.test(clean) ? `"${clean}"` : clean} <${address}>`;
}

/**
 * `oneClick` promises that `url` takes a POST with no sign-in and no further question: mail providers send it from
 * their own servers. Leave it off for an address that opens a settings page.
 */
export function unsubscribeHeaders(url: string, opts: { oneClick?: boolean } = {}): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>`,
    ...(opts.oneClick ? { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {}),
  };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  middot: "\u00b7",
  bull: "\u2022",
  hellip: "\u2026",
  rarr: "\u2192",
  larr: "\u2190",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ndash: "\u2013",
  copy: "\u00a9",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/**
 * The fallback text part for a mail that arrives with none. Hidden parts (the preheader, `<style>`, `<head>`) are
 * left out. `composeEmail` never needs this.
 */
export function htmlToText(html: string): string {
  const text = String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<([a-z0-9]+)\b[^>]*\bstyle="[^"]*display:\s*none[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_whole, href: string, label: string) => {
      const shown = label.replace(/<[^>]+>/g, "").trim();
      const url = decodeEntities(href).replace(/^mailto:|^tel:/i, "");
      if (!shown) return url;
      return decodeEntities(shown) === url ? shown : `${shown} (${url})`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|table|ul|ol|blockquote|pre)>/gi, "\n\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** RFC 3834's mark of a machine's mail, and Exchange's switch for the same thing. */
export const AUTOMATIC_HEADERS: Readonly<Record<string, string>> = {
  "Auto-Submitted": "auto-generated",
  "X-Auto-Response-Suppress": "OOF, AutoReply",
};

export interface FinishOptions {
  /** A person wrote and sent this mail (a share with their own note, a letter): no automatic-mail headers. */
  byPerson?: boolean;
}

interface Unfinished {
  subject: string;
  html: string;
  text?: string | null;
  headers?: Record<string, string>;
}

/** A header the caller named wins, in any letter case. Safe to call twice. */
/**
 * Where a reply goes when a mail names nowhere itself: `EMAIL_REPLY_TO`, when it is a plain address. Foxden's automatic
 * mail comes from an address with no mailbox behind it (hello@foxden.codefox.ai), so without this a reply bounces. A
 * hosted Foxden sets it to its owner, so replies to mail sent to a customer's contacts stay inside that company; the
 * portal sets its support address. Never on a mail a person wrote: its sender is the one to answer.
 * ponytail: read from the process here, the one place both wire drivers pass through, rather than threaded through
 * every product's config; a product that wants another default sets `replyTo` on the message.
 */
export function defaultReplyTo(
  byPerson?: boolean,
  env: Record<string, string | undefined> | undefined = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env,
): string | undefined {
  if (byPerson) return undefined;
  const value = env?.EMAIL_REPLY_TO?.trim();
  return value && isEmailAddress(value) ? value : undefined;
}

export function finishMail<M extends Unfinished>(mail: M, opts: FinishOptions = {}): M & { text: string; headers: Record<string, string> } {
  const own = mail.headers ?? {};
  const named = new Set(Object.keys(own).map((k) => k.toLowerCase()));
  const standing = opts.byPerson ? {} : Object.fromEntries(Object.entries(AUTOMATIC_HEADERS).filter(([k]) => !named.has(k.toLowerCase())));
  return {
    ...mail,
    subject: subjectLine(mail.subject),
    text: mail.text?.trim() ? mail.text : htmlToText(mail.html),
    headers: { ...standing, ...own },
  };
}
