import { lintEmail, type LintIssue } from "@codefox/shared/email/lint.ts";

/**
 * A heuristic, so it never stops a send; five means "likely to be filtered". What the suite's `lintEmail` already
 * finds is read from its findings, never found a second time.
 */
export type SpamBand = "fine" | "worth_fixing" | "likely_filtered";

export type SpamFix = "write" | "sender" | "sending";

export interface SpamFinding {
  rule: string;
  points: number;
  words: string;
  fix: SpamFix;
}

export interface SpamResult {
  score: number;
  band: SpamBand;
  findings: SpamFinding[];
}

export interface SpamMessage {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Without the footer every email carries; the whole body's when not given. */
  writtenChars?: number;
}

export interface SpamContext {
  /** Null when none is chosen yet. */
  senderDomain: string | null;
  /** Null when there is no sender. */
  domainPasses: boolean | null;
  serviceName: string;
  dmarcPolicy: "none" | "quarantine" | "reject" | null;
  /** Null when links are not tracked. */
  trackingHost: string | null;
}

export const SPAM_NOTE =
  "This checks the email itself. Where it lands depends more on your domain's reputation and on what readers do with your mail, which no check before sending can see.";

export const BAND_WORDS: Readonly<Record<SpamBand, { label: string; tone: "success" | "warning" | "danger" }>> = {
  fine: { label: "Looks fine", tone: "success" },
  worth_fixing: { label: "Worth fixing", tone: "warning" },
  likely_filtered: { label: "Likely to be filtered", tone: "danger" },
};

export const bandOf = (score: number): SpamBand => (score >= 5 ? "likely_filtered" : score >= 3 ? "worth_fixing" : "fine");

const MORE_PHRASES = ["winner", "cash bonus"];
const PHRASES_MAX = 1.5;

const decode = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
export const visibleText = (html: string) =>
  decode(html.replace(/<(head|style|title|script)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** Near enough: the last two labels, or three under a two-letter country's second level. */
export function orgDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length <= 2) return labels.join(".");
  const [second, tld] = labels.slice(-2) as [string, string];
  return tld.length === 2 && ["co", "com", "org", "net", "ac", "gov", "ltd", "plc"].includes(second) ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}

const has = (issues: LintIssue[], rule: string, detail?: RegExp) => issues.some((i) => i.rule === rule && (!detail || detail.test(i.detail)));

export function spamFindings(msg: SpamMessage, ctx: SpamContext): SpamFinding[] {
  const out: SpamFinding[] = [];
  const add = (rule: string, points: number, words: string, fix: SpamFix) => out.push({ rule, points, words, fix });
  const lint = lintEmail({ subject: msg.subject, html: msg.html, text: msg.text, headers: msg.headers });
  const headers = Object.fromEntries(Object.entries(msg.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const body = visibleText(msg.html);
  const words = body.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const links = [...msg.html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gi)].map((m) => decode(m[1]!)).filter((h) => /^https?:\/\//i.test(h));

  if (ctx.senderDomain && ctx.domainPasses === false)
    add("domain.failing", 3.0, `${ctx.senderDomain} does not pass its checks on ${ctx.serviceName}. Mail that fails them is filtered or refused.`, "sender");
  if (!headers["list-unsubscribe"] || !/one-click/i.test(headers["list-unsubscribe-post"] ?? ""))
    add("unsubscribe.missing", 3.0, "This email has no one-click unsubscribe. Gmail and Yahoo require one for bulk mail.", "write");
  if (has(lint, "html.link-mismatch")) add("link.mismatch", 2.0, "A link's words show one address and it goes to another.", "write");
  if (has(lint, "html.link", /IP address/)) add("link.ip", 2.0, "A link goes to a number, not a name.", "write");
  if (/<img\b/i.test(msg.html) && (msg.writtenChars ?? body.length) < 200)
    add("images.most", 2.0, "One picture carries most of the email. Mail made of pictures is filtered more often, and readers with pictures off see nothing.", "write");
  if (has(lint, "subject.fake-reply")) add("subject.reply", 2.0, "The subject looks like a reply. On an email that misleads the reader.", "write");
  const letters = msg.subject.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 10 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length >= 0.6) add("subject.capitals", 1.5, "The subject is in capitals.", "write");
  if (has(lint, "html.hidden")) add("text.hidden", 1.5, "Some text is hidden.", "write");
  if (has(lint, "html.link", /shortener/))
    add("link.shortener", 1.5, "A link goes through a link shortener: filters distrust them. Use the address itself, or a short link on your own domain.", "write");
  if ((msg.subject.match(/!/g) ?? []).length >= 2) add("subject.exclamation", 1.0, "The subject has several exclamation marks.", "write");
  if (/(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|io|co|uk|info|biz)\b/i.test(msg.subject)) add("subject.address", 1.0, "The subject holds a web address.", "write");
  const shouted = words.filter((w) => {
    const l = w.replace(/[^\p{L}]/gu, "");
    return l.length >= 2 && l === l.toUpperCase() && l !== l.toLowerCase();
  });
  if (words.length >= 20 && shouted.length / words.length > 0.3) add("text.capitals", 1.0, "Much of the text is in capitals.", "write");
  if (has(lint, "html.size")) add("body.clipped", 1.0, "Gmail cuts this email short, and the unsubscribe link with it.", "write");
  if (words.length > 0 && links.length * 15 > words.length) add("links.many", 1.0, "There are many links for the amount of text.", "write");

  const lower = `${msg.subject}\n${msg.text}\n${body}`.toLowerCase();
  const phrases = [...lint.filter((i) => i.rule === "copy.scored-phrase").map((i) => i.detail.replace(/^"|"$/g, "")), ...MORE_PHRASES.filter((p) => new RegExp(`\\b${p}\\b`).test(lower))];
  let phrasePoints = 0;
  for (const p of phrases) {
    const points = Math.min(0.5, PHRASES_MAX - phrasePoints);
    if (points <= 0) break;
    phrasePoints += points;
    add("copy.phrase", points, `'${p.charAt(0).toUpperCase()}${p.slice(1)}' is a phrase filters count against an email.`, "write");
  }

  const domains = new Set(links.map(hostOf).filter((h): h is string => Boolean(h)).map(orgDomain));
  if (domains.size > 6) add("links.domains", 0.5, "Links go to many different sites.", "write");
  if (ctx.trackingHost && ctx.senderDomain && orgDomain(ctx.trackingHost) !== orgDomain(ctx.senderDomain))
    add("links.tracking", 0.5, `Your tracked links go through ${ctx.trackingHost} while your mail comes from ${orgDomain(ctx.senderDomain)}.`, "sending");
  if (ctx.dmarcPolicy === "none") add("dmarc.none", 0.3, "Your DMARC policy only watches. Move it to quarantine once your mail passes.", "sending");
  return out;
}

export function scoreSpam(msg: SpamMessage, ctx: SpamContext): SpamResult {
  const findings = spamFindings(msg, ctx);
  const score = Math.round(findings.reduce((n, f) => n + f.points, 0) * 10) / 10;
  return { score, band: bandOf(score), findings };
}
