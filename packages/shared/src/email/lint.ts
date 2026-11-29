/**
 * What a spam filter, a mailbox provider and a careful reader object to, as a check a test can run.
 *
 * `lintEmail` reads one finished mail (subject, HTML, text, headers) and names everything in it that costs
 * deliverability or trust. Each product runs its own templates through it (`tests/email-deliverable.test.ts`
 * and the product suites), so a mail that would trip one of these never ships. It is a reading of the mail,
 * not of the sending domain: SPF, DKIM, DMARC and reputation are outside any template's reach.
 *
 * The rules, by what they guard:
 *
 * - **Looks like bulk or a forgery to a filter**: no text part; no subject, or one that shouts, repeats its
 *   punctuation or pretends to be a reply; a script, a form, an embedded frame or an event handler; a link by
 *   IP address or through a link shortener; a link whose words show one address and whose target is another
 *   (the shape of a phishing mail); text hidden from the reader (other than the one inbox preview line);
 *   words the filters score ("act now", "risk-free").
 * - **Breaks in a mail client**: no doctype, language or title; an image with no alt text, or one that is not
 *   an absolute https address (a `data:` image is stripped); a link that is not https, mailto or tel; a body
 *   past the size at which Gmail cuts it off and hides the footer with it.
 * - **Leaves a person no way out**: mail a person can turn off (`optOut`) without `List-Unsubscribe`, or a
 *   one-click promise with no https address behind it.
 * - **House style**: an em dash (root AGENTS.md, "Writing style").
 *
 * Dependency-free. It is a set of regular expressions over HTML the suite itself writes, not a parser for
 * arbitrary markup.
 */

export interface LintInput {
  subject: string;
  html: string;
  text?: string | null;
  headers?: Record<string, string>;
  /** A person can turn this mail off (a digest, a reminder, an outbound letter): it must say how in a header. */
  optOut?: boolean;
}

export interface LintIssue {
  /** A stable key, `area.rule`. */
  rule: string;
  detail: string;
}

/** Gmail shows "[Message clipped]" past 102 KB and hides everything after it, the unsubscribe link included. */
export const MAX_HTML_BYTES = 100_000;

/** Phrases the common filters score. A product mail has no use for any of them. */
const SCORED_PHRASES = [
  "act now",
  "click here",
  "100% free",
  "risk-free",
  "risk free",
  "no obligation",
  "limited time",
  "buy now",
  "order now",
  "free gift",
  "earn money",
  "dear friend",
  "you have been selected",
  "congratulations",
  "once in a lifetime",
  "satisfaction guaranteed",
  "double your",
  "no credit card",
];

const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly", "cutt.ly", "tiny.cc", "lnkd.in"]);

const decode = (value: string) =>
  value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const strip = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function subjectIssues(subject: string, out: LintIssue[]): void {
  const s = subject;
  if (!s.trim()) return void out.push({ rule: "subject.empty", detail: "a mail needs a subject" });
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) out.push({ rule: "subject.control", detail: "a line break or control character (pass it through subjectLine)" });
  if (s.length > 200) out.push({ rule: "subject.long", detail: `${s.length} characters` });
  const letters = s.replace(/[^\p{L}]/gu, "");
  const upper = letters.replace(/[^\p{Lu}]/gu, "");
  if (letters.length >= 10 && upper.length / letters.length > 0.5) out.push({ rule: "subject.shout", detail: "mostly capitals" });
  if (/[!?]{2,}|\$\$|!\s*$/.test(s)) out.push({ rule: "subject.punctuation", detail: "repeated or closing exclamation" });
  if (/^\s*(re|fw|fwd)\s*:/i.test(s)) out.push({ rule: "subject.fake-reply", detail: "starts like a reply or a forward" });
}

function htmlIssues(html: string, out: LintIssue[]): void {
  const document = /<html\b/i.test(html);
  if (document) {
    if (!/^\s*<!doctype html/i.test(html)) out.push({ rule: "html.doctype", detail: "no doctype" });
    if (!/<html\b[^>]*\blang="[a-z-]+"/i.test(html)) out.push({ rule: "html.lang", detail: "no lang on <html>" });
    if (!/<title>[^<]+<\/title>/i.test(html)) out.push({ rule: "html.title", detail: "no <title>" });
  }
  if (/<(script|iframe|form|object|embed|input|button|video|audio)\b/i.test(html)) out.push({ rule: "html.active", detail: "a script, form, frame or embedded object" });
  if (/\son[a-z]+\s*=/i.test(html.replace(/>[^<]*</g, "><"))) out.push({ rule: "html.active", detail: "an event handler attribute" });
  if (/javascript:/i.test(html)) out.push({ rule: "html.active", detail: "a javascript: address" });
  if (/<link\b|@import/i.test(html)) out.push({ rule: "html.external-css", detail: "an external stylesheet" });
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > MAX_HTML_BYTES) out.push({ rule: "html.size", detail: `${bytes} bytes; Gmail clips a mail past 102 KB` });

  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    if (!/\balt="/i.test(tag)) out.push({ rule: "html.image-alt", detail: tag.slice(0, 80) });
    const src = /\bsrc="([^"]*)"/i.exec(tag)?.[1] ?? "";
    if (!/^https:\/\//i.test(decode(src))) out.push({ rule: "html.image-src", detail: `not an absolute https address: ${src.slice(0, 60)}` });
  }

  for (const [, rawHref, inner] of html.matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode(rawHref!);
    const label = strip(inner!);
    if (/^(mailto|tel):/i.test(href)) continue;
    const host = hostOf(href);
    if (!/^https:\/\//i.test(href) || !host) {
      out.push({ rule: "html.link", detail: `not https, mailto or tel: ${href.slice(0, 60)}` });
      continue;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) out.push({ rule: "html.link", detail: `an IP address: ${host}` });
    if (SHORTENERS.has(host)) out.push({ rule: "html.link", detail: `a link shortener: ${host}` });
    if (/^(click here|here|link|this link)$/i.test(label)) out.push({ rule: "html.link-text", detail: `"${label}" says nothing about where it goes` });
    // Words that are themselves an address must be the address the link opens. An address is something with a
    // scheme, a leading "www." or a path: a bare "report.pdf" is a file's name, not a host.
    const shown = /^(?:https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)|(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=\/))(?:[/:?#]\S*)?$/i
      .exec(label)
      ?.slice(1)
      .find(Boolean)
      ?.toLowerCase();
    if (shown && shown !== host) out.push({ rule: "html.link-mismatch", detail: `shows ${shown}, opens ${host}` });
  }

  const hidden = [...html.matchAll(/<[a-z0-9]+\b[^>]*\bstyle="[^"]*(display:\s*none|visibility:\s*hidden|font-size:\s*0(px)?\s*(?=[;"])|opacity:\s*0\s*(?=[;"]))[^"]*"/gi)];
  if (hidden.length > 1) out.push({ rule: "html.hidden", detail: `${hidden.length} hidden elements; only the inbox preview line may be hidden` });
  if (/[​‌‍⁠﻿͏]|&#(8203|8204|8205|8288|65279|847);/i.test(html)) out.push({ rule: "html.hidden", detail: "invisible characters" });

  if (/<img\b/i.test(html) && strip(html.replace(/<(head|style|title)\b[\s\S]*?<\/\1>/gi, "")).length < 40) out.push({ rule: "html.image-only", detail: "an image with almost no words beside it" });
}

function copyIssues(mail: LintInput, out: LintIssue[]): void {
  const words = `${mail.subject}\n${mail.text ?? ""}\n${strip(mail.html.replace(/<(head|style|title)\b[\s\S]*?<\/\1>/gi, ""))}`;
  const lower = words.toLowerCase();
  for (const phrase of SCORED_PHRASES) if (lower.includes(phrase)) out.push({ rule: "copy.scored-phrase", detail: `"${phrase}"` });
  if (/—|&mdash;/.test(`${words}${mail.html}`)) out.push({ rule: "style.em-dash", detail: "an em dash; use a comma, a colon or two sentences" });
}

function headerIssues(mail: LintInput, out: LintIssue[]): void {
  const headers = Object.fromEntries(Object.entries(mail.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const list = headers["list-unsubscribe"];
  if (mail.optOut && !list) out.push({ rule: "headers.unsubscribe", detail: "mail a person can turn off needs List-Unsubscribe (unsubscribeHeaders)" });
  if (list && !/^<(https:\/\/|mailto:)[^<>\s]+>$/i.test(list.trim())) out.push({ rule: "headers.unsubscribe", detail: `not one <https://...> or <mailto:...> address: ${list.slice(0, 60)}` });
  if (headers["list-unsubscribe-post"] && !/^<https:\/\//i.test(list?.trim() ?? "")) out.push({ rule: "headers.one-click", detail: "List-Unsubscribe-Post needs an https List-Unsubscribe address" });
  for (const [name, value] of Object.entries(mail.headers ?? {})) {
    if (/[\r\n]/.test(name + value)) out.push({ rule: "headers.control", detail: `a line break in ${name.slice(0, 40)}` });
  }
}

/** Everything in this mail a filter or a reader would object to; empty when there is nothing. */
export function lintEmail(mail: LintInput): LintIssue[] {
  const out: LintIssue[] = [];
  subjectIssues(mail.subject, out);
  if (!mail.text?.trim()) out.push({ rule: "text.missing", detail: "no text part: an HTML-only mail scores as bulk" });
  htmlIssues(mail.html, out);
  copyIssues(mail, out);
  headerIssues(mail, out);
  return out;
}

/** The issues as lines, for a test's failure message. */
export function lintReport(mail: LintInput): string[] {
  return lintEmail(mail).map((issue) => `${issue.rule}: ${issue.detail}`);
}
