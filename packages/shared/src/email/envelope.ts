/**
 * What every mail carries besides its words: a clean subject, a sender a mail server will not misread, a text
 * part, and the headers that tell a mailbox this is a machine's mail and how to stop it.
 *
 * `finishMail` applies all of it, and both wire drivers call it (`email/resend.ts` for Resend, and each SMTP
 * send), so no product decides any of this for itself. Eight senders once did, and they disagreed: three
 * cleaned a subject and five did not, two quoted a sender's name and three did not, one could send HTML with
 * no text part, and none said the mail was automatic.
 *
 * What it does, and why a mailbox provider cares:
 *
 * - **A text part, always.** A mail with only an HTML part scores as bulk (SpamAssassin's `MIME_HTML_ONLY`)
 *   and is unreadable in a text client. A mail that arrives without one gets the HTML's words (`htmlToText`).
 * - **A subject on one line.** A line break in a subject ends the header, and what follows becomes a header
 *   of its own: that is how a name typed into a public form turns into a `Bcc`.
 * - **`Auto-Submitted: auto-generated`** (RFC 3834) and `X-Auto-Response-Suppress`, so an out-of-office
 *   reply or another machine does not answer, and two machines never mail each other in a loop. A mail a
 *   person wrote and sent (`byPerson`) does not carry them: its sender wants the out-of-office reply.
 * - **`List-Unsubscribe`** on mail a person can turn off (`unsubscribeHeaders`), with the one-click pair
 *   (RFC 8058) where the address takes a POST. A person who cannot find the way out presses Spam instead,
 *   and that costs the sending domain far more than the header does.
 *
 * What it cannot do: SPF, DKIM and DMARC are DNS records on the sending domain, and a domain's reputation is
 * earned by what it sends. `foxden doctor` checks the records.
 *
 * Dependency-free (no Node import), so Pulse's CommonJS build and a worker can take it.
 */

/** The longest subject a mail leaves with. Mail clients show about 60 characters; this is only the hard stop. */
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
 * `Name <address>` for a From or Reply-To, safe whatever the name is: a quote, a backslash, an angle bracket
 * or a line break in a name a person typed cannot close the name early or start another header. A name with
 * a comma or a full stop is quoted, as the grammar asks. A blank name gives the bare address.
 */
export function formatSender(name: string | null | undefined, address: string): string {
  const clean = subjectLine(name ?? "", 120).replace(/["\\<>]/g, "").trim();
  if (!clean) return address;
  return `${NEEDS_QUOTES.test(clean) ? `"${clean}"` : clean} <${address}>`;
}

/**
 * The headers that put an Unsubscribe link beside the sender's name in Gmail, Apple Mail and Outlook.
 * `oneClick` adds RFC 8058's `List-Unsubscribe-Post`, which is a promise that `url` takes a POST with no
 * sign-in and no further question: mail providers send it from their own servers. Leave it off for an
 * address that opens a settings page.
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
 * The words of an HTML mail as plain text: the fallback text part for a mail that arrives with none (a
 * template somebody wrote as HTML only). A link becomes its label and its address, a list item a dash, a
 * block a line. Hidden parts (the preheader, `<style>`, `<head>`) are left out. A product that builds its
 * mail with `composeEmail` never needs this: it gets both parts from the same description.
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

/**
 * A mail as it leaves: subject on one line, a text part, and the standing headers under whatever the caller
 * set (a header the caller named wins, in any letter case). Safe to call twice.
 */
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
