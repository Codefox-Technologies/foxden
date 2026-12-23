import { emailFrame } from "@codefox/shared/email/frame.ts";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { lintEmail, type LintIssue } from "@codefox/shared/email/lint.ts";
import {
  BLOCK_LABEL,
  checkDocument,
  FOOTER_DEFAULTS,
  OWN_IMAGE,
  isSafeHref,
  isSafeImageSrc,
  type Block,
  type CheckOptions,
  type ColumnChild,
  type EmailDocument,
  type InlineNode,
  type ListNode,
  type MergeNode,
  type Paragraph,
  type PlainInline,
  type RichText,
} from "./document";
import type { AskContext, AskSurvey } from "@/lib/feedback/ask-shapes";
import { compileHtml, drawHtml, drawText, htmlDraws } from "./html";
import { shownTo, type ShowAs } from "./conditions";
import { REFERRAL_COPY } from "@/lib/feedback/words";
import { findingsFrom, type Finding } from "./findings";
import { FONTS, paletteFor, SPACE, SPACER_HEIGHTS, TYPE, type EmailPalette } from "./palette";

/** A safety net: every stored document passed the document's own check. */
const ALIGN = new Set(["left", "center", "right"]);
const alignOf = (value: unknown): "left" | "center" | "right" => (typeof value === "string" && ALIGN.has(value) ? (value as "left" | "center" | "right") : "left");

/**
 * Tables and inline styles, because that is what every mail client draws the same; Outlook keeps a border where it
 * drops padding, so a button is a link's border.
 * Every word from a person or a contact is escaped where it lands, and every link is checked again here, so a draft
 * mid-edit can never put a bad one in the HTML. The footer's unsubscribe link is never rewritten for tracking.
 * Client-safe.
 */

/** A missing or blank value takes the field's fallback. */
export interface MergeValues {
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
  email?: string | null;
  attributes?: Readonly<Record<string, string | null | undefined>>;
}

export interface LinkPlace {
  blockId: string;
  kind: "text" | "image" | "button" | "quote";
  words?: string;
  /** The hook is asked once for each. */
  part?: "html" | "text";
}
export type LinkHook = (href: string, place: LinkPlace) => string;

export interface RenderContext {
  /** As Foxden Admin holds it, or null. */
  companyAccent: string | null;
  /** The logo is an https address. */
  company: { name: string; address: string | null; logoUrl?: string | null };
  baseUrl: string;
  /** A contact's own in a campaign, a stand-in in a preview or a test. https only. */
  unsubscribeUrl: string;
  values: MergeValues;
  /** The wording rules read it too. A template has none. */
  subject?: string;
  /** Every followable link but the unsubscribe one goes through it. */
  link?: LinkHook;
  /** https. None: no pixel. */
  pixel?: string;
  /**
   * Without `urls` (a preview, a test) each ask's links are stand-ins. A reader's own addresses never pass through
   * `link`: they are theirs alone and nothing to count.
   */
  asks?: AskContext;
  /**
   * `"none"` where nobody in particular is reading. Absent, the stand-in. It never passes `link`: the booking is what
   * is counted.
   */
  booking?: { url(memberId: string): string } | "none";
  /**
   * Absent, a reader who matches none of its conditions; `"every"`, every block (the checks, and the links a send
   * records).
   */
  show?: ShowAs;
  /** The public archive's copy leaves out the email's only blocks. */
  place?: "email" | "archive";
  /** It never passes `link`: it is not a click on the content, and mail scanners follow every link. */
  webCopy?: { url: string } | "stand-in" | "none";
  /**
   * No link passes `link`, no pixel is drawn, the reader's asks are left out and the footer has no unsubscribe link:
   * nobody in particular is reading.
   */
  archive?: { topic: string; sentOn: string; indexUrl: string; signUpUrl: string | null };
  /** Frozen with a send, drawn where the email still says Growth's own words. Absent, the email's own. */
  footerWords?: { why: string; unsubscribe: string };
}

export const ARCHIVE_COPY_WORDS = {
  all: "All emails",
  signUp: "Get it by email",
  wentTo: (topic: string) => `This email went to people who subscribed to ${topic}.`,
} as const;

/** One reader's own links: never in the archive. */
const ASK_BLOCKS: ReadonlySet<string> = new Set(["survey", "review", "referral"]);

const SAFE_URL = /^https:\/\/[^\s"<>]+$/i;

function archiveBarRow(a: NonNullable<RenderContext["archive"]>, color: string): string {
  const back = SAFE_URL.test(a.indexUrl) ? ` <a href="${escapeHtml(a.indexUrl)}" class="gw-footer-link" style="color:${color};text-decoration:underline">${ARCHIVE_COPY_WORDS.all}</a>` : "";
  return `<tr><td class="gw-footer" align="center" style="padding:0 0 18px;font-family:${FONTS.body};font-size:${TYPE.footer}px;line-height:1.6;color:${color};text-align:center"><strong>${escapeHtml(a.topic)}</strong>, ${escapeHtml(a.sentOn)}.${back}</td></tr>\n`;
}

function archiveFooterHtml(c: Ctx, ctx: RenderContext, a: NonNullable<RenderContext["archive"]>): string {
  const lines = addressLines(ctx).map(escapeHtml);
  const who = `<strong>${escapeHtml(ctx.company.name)}</strong>${lines.length ? `<br>${lines.join("<br>")}` : ""}`;
  const color = c.palette.light.footer;
  const signUp = a.signUpUrl && SAFE_URL.test(a.signUpUrl) ? `<p style="margin:0"><a href="${escapeHtml(a.signUpUrl)}" class="gw-footer-link" style="color:${color};text-decoration:underline">${ARCHIVE_COPY_WORDS.signUp}</a></p>` : "";
  return `<tr><td class="gw-footer" align="center" style="padding:26px 28px 4px;font-family:${FONTS.body};font-size:${TYPE.footer}px;line-height:1.6;color:${color};text-align:center"><p style="margin:0 0 10px">${who}</p><p style="margin:0 0 10px">${escapeHtml(ARCHIVE_COPY_WORDS.wentTo(a.topic))}</p>${signUp}</td></tr>`;
}

function archiveFooterText(ctx: RenderContext, a: NonNullable<RenderContext["archive"]>): string {
  return ["--", ctx.company.name, ...addressLines(ctx), "", ARCHIVE_COPY_WORDS.wentTo(a.topic), ...(a.signUpUrl ? [`${ARCHIVE_COPY_WORDS.signUp}: ${a.signUpUrl}`] : [])].join("\n");
}

/** Always https, as the unsubscribe stand-in. */
export function webCopyStandIn(baseUrl: string): string {
  return `${baseUrl.replace(/^http:\/\//i, "https://").replace(/\/+$/, "")}/v/preview`;
}

/** The web copy line's address for this email and reader, or null when it draws none. */
function webCopyUrlOf(doc: EmailDocument, ctx: RenderContext): string | null {
  if (!doc.settings.webCopy?.show || ctx.place === "archive" || ctx.webCopy === "none") return null;
  const url = typeof ctx.webCopy === "object" ? ctx.webCopy.url : webCopyStandIn(ctx.baseUrl);
  return /^https:\/\/[^\s"<>]+$/i.test(url) ? url : null;
}

function webCopyRow(words: string, url: string, color: string): string {
  return `<tr><td class="gw-footer" align="center" style="padding:0 0 14px;font-family:${FONTS.body};font-size:${TYPE.footer}px;line-height:1.6;color:${color};text-align:center"><a href="${escapeHtml(url)}" class="gw-footer-link" style="color:${color};text-decoration:underline">${escapeHtml(words)}</a></td></tr>\n`;
}

export interface RenderedEmail {
  html: string;
  text: string;
  findings: Finding[];
}

const MIN_COLUMN = 200;

const contentWidth = (width: number) => width - SPACE.cardX * 2;

/** Escaped, and with no "=" a lint could read as an event handler inside alt text. */
const attr = (value: string) => escapeHtml(value).replace(/=/g, "&#61;");

export function mergeValue(field: MergeNode["attrs"], values: MergeValues): string {
  // A booking link has no value of the contact's: its fallback is its words.
  const raw = field.field === "booking_link" ? null : field.field === "attribute" ? (field.key ? values.attributes?.[field.key] : null) : values[field.field];
  const value = typeof raw === "string" ? raw.trim() : "";
  return value || field.fallback;
}

interface Ctx {
  doc: EmailDocument;
  palette: EmailPalette;
  values: MergeValues;
  baseUrl: string;
  link: LinkHook;
  /** An unfinished button still draws (with no link), an image without a picture draws nothing. */
  draft: boolean;
  asks?: AskContext;
  booking?: RenderContext["booking"];
}

function bookingUrl(field: MergeNode["attrs"], c: Ctx): string | null {
  if (field.field !== "booking_link" || !field.key || c.booking === "none") return null;
  return c.booking ? c.booking.url(field.key) : `${httpsBase(c.baseUrl)}/book/preview`;
}

function inlineHtml(nodes: ReadonlyArray<InlineNode | PlainInline>, c: Ctx, place: LinkPlace): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "<br>";
      if (n.type === "mergeField") {
        const words = escapeHtml(mergeValue(n.attrs, c.values));
        const book = bookingUrl(n.attrs, c);
        return book ? `<a href="${escapeHtml(book)}" class="gw-link" style="color:${c.palette.light.link};text-decoration:underline">${words}</a>` : words;
      }
      let out = escapeHtml(n.text);
      const marks = "marks" in n ? (n.marks ?? []) : [];
      for (const m of marks) {
        if (m.type === "bold") out = `<strong>${out}</strong>`;
        else if (m.type === "italic") out = `<em>${out}</em>`;
        else if (m.type === "underline") out = `<u>${out}</u>`;
      }
      const link = marks.find((m) => m.type === "link");
      if (link && link.type === "link" && isSafeHref(link.attrs.href)) {
        out = `<a href="${escapeHtml(c.link(link.attrs.href, { ...place, words: n.text, part: "html" }))}" class="gw-link" style="color:${c.palette.light.link};text-decoration:underline">${out}</a>`;
      }
      return out;
    })
    .join("");
}

/** A mail address or a number bare, a web page whole. */
const shownHref = (href: string) => href.replace(/^(mailto|tel):/i, "");

function inlineText(nodes: ReadonlyArray<InlineNode | PlainInline>, c: Ctx, place: LinkPlace): string {
  // Neighbouring words under one link are one link, not one address per word.
  const runs: Array<{ words: string; href: string | null }> = [];
  for (const n of nodes) {
    const words = n.type === "hardBreak" ? "\n" : n.type === "mergeField" ? mergeValue(n.attrs, c.values) : n.text;
    const link = n.type === "text" && "marks" in n ? n.marks?.find((m) => m.type === "link") : undefined;
    const href = n.type === "mergeField" ? bookingUrl(n.attrs, c) : link && link.type === "link" && isSafeHref(link.attrs.href) ? c.link(link.attrs.href, { ...place, words: n.type === "text" ? n.text : "", part: "text" }) : null;
    const last = runs[runs.length - 1];
    if (last && last.href === href) last.words += words;
    else runs.push({ words, href });
  }
  return runs
    .map(({ words, href }) => {
      if (!href) return words;
      const shown = shownHref(href);
      return words.trim() === shown ? words : `${words} (${shown})`;
    })
    .join("");
}

/** Trailing empty paragraphs are the editor's, not the writer's. */
function trimmed(nodes: ReadonlyArray<Paragraph | ListNode>): Array<Paragraph | ListNode> {
  const out = [...nodes];
  while (out.length && out[out.length - 1]!.type === "paragraph" && !(out[out.length - 1] as Paragraph).content?.length) out.pop();
  return out;
}

function richHtml(nodes: ReadonlyArray<Paragraph | ListNode>, c: Ctx, place: LinkPlace): string {
  const parts = trimmed(nodes);
  return parts
    .map((n, i) => {
      const gap = i === parts.length - 1 ? 0 : SPACE.paragraph;
      if (n.type === "paragraph") {
        const inner = n.content?.length ? inlineHtml(n.content, c, place) : "&nbsp;";
        return `<p style="margin:0 0 ${gap}px">${inner}</p>`;
      }
      return listHtml(n, c, place, gap);
    })
    .join("");
}

function listHtml(list: ListNode, c: Ctx, place: LinkPlace, gap: number): string {
  const tag = list.type === "orderedList" ? "ol" : "ul";
  const start = list.type === "orderedList" && list.attrs?.start && list.attrs.start > 1 ? ` start="${list.attrs.start}"` : "";
  const items = list.content
    .map((item) => {
      const inner = item.content
        .map((n, i) => (n.type === "paragraph" ? `${i > 0 ? "<br>" : ""}${n.content?.length ? inlineHtml(n.content, c, place) : ""}` : listHtml(n, c, place, 0)))
        .join("");
      return `<li style="margin:0 0 ${SPACE.item}px">${inner}</li>`;
    })
    .join("");
  return `<${tag}${start} style="margin:0 0 ${gap}px;padding:0 0 0 ${SPACE.indent}px">${items}</${tag}>`;
}

function richText(nodes: ReadonlyArray<Paragraph | ListNode>, c: Ctx, place: LinkPlace, indent = ""): string {
  return trimmed(nodes)
    .map((n) => {
      if (n.type === "paragraph") return indent + (n.content?.length ? inlineText(n.content, c, place) : "");
      return n.content
        .map((item, i) => {
          const bullet = n.type === "orderedList" ? `${(n.attrs?.start ?? 1) + i}. ` : "- ";
          return item.content
            .map((child, j) => (child.type === "paragraph" ? `${indent}${j === 0 ? bullet : "  "}${child.content?.length ? inlineText(child.content, c, place) : ""}` : richText([child], c, place, `${indent}  `)))
            .join("\n");
        })
        .join("\n");
    })
    .join("\n\n");
}

function imageSrc(src: string, baseUrl: string): string {
  return OWN_IMAGE.test(src) ? `${baseUrl.replace(/\/+$/, "")}${src}` : src;
}

/**
 * As a server with an https address serves it: on one reached over plain http the https rule would refuse every
 * uploaded picture for something no one can change in the email.
 */
function checked(html: string, baseUrl: string): string {
  if (!/^http:\/\//i.test(baseUrl)) return html;
  const own = (base: string) => `src="${attr(`${base.replace(/\/+$/, "")}/api/public/images/`)}`;
  return html.split(own(baseUrl)).join(own(httpsBase(baseUrl)));
}

/** A link in mail never goes out as plain http. */
const httpsBase = (baseUrl: string): string => baseUrl.replace(/^http:\/\//i, "https://").replace(/\/+$/, "");

export const scaleOf = (s: Pick<AskSurvey, "scaleMin" | "scaleMax">): number[] => Array.from({ length: s.scaleMax - s.scaleMin + 1 }, (_, i) => s.scaleMin + i);

/** With no reader (a preview, a test), the stand-in. */
function answerUrl(c: Ctx, surveyId: string, score?: number): string {
  if (c.asks?.urls) return c.asks.urls.answer(surveyId, score);
  return `${httpsBase(c.baseUrl)}/f/preview${score === undefined ? "" : `?s=${score}`}`;
}

/** The end words as one sentence: "0 means not at all likely, 10 means extremely likely". */
export function endWords(s: Pick<AskSurvey, "scaleMin" | "scaleMax" | "lowLabel" | "highLabel">): string {
  const parts = [s.lowLabel ? `${s.scaleMin} means ${s.lowLabel.charAt(0).toLowerCase()}${s.lowLabel.slice(1)}` : "", s.highLabel ? `${s.scaleMax} means ${s.highLabel.charAt(0).toLowerCase()}${s.highLabel.slice(1)}` : ""];
  return parts.filter(Boolean).join(", ");
}

/** A phone wraps more than seven into two rows. Named "9 of 10" for a screen reader. */
function surveyHtml(surveyId: string, align: "left" | "center", c: Ctx): string {
  const s = surveyId ? c.asks?.surveys[surveyId] : undefined;
  if (!s) return "";
  const { light } = c.palette;
  const numbers = scaleOf(s);
  const wide = numbers.length > 7 ? " gw-scale-wide" : "";
  const cell = 100 / numbers.length;
  const cells = numbers
    .map(
      (n) =>
        `<td class="gw-scale-cell" align="center" width="${cell.toFixed(2)}%" style="padding:0 2px"><a href="${escapeHtml(answerUrl(c, surveyId, n))}" aria-label="${n} of ${s.scaleMax}" class="gw-score" style="display:block;border:1px solid ${light.border};border-radius:6px;padding:10px 0;text-align:center;color:${light.ink};font-family:${FONTS.body};font-size:${TYPE.body}px;font-weight:600;line-height:1.2;text-decoration:none">${n}</a></td>`,
    )
    .join("");
  const ends = s.lowLabel || s.highLabel
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td class="gw-muted" align="left" style="padding:8px 2px 0;font-size:${TYPE.small}px;line-height:1.4;color:${light.muted};text-align:left">${escapeHtml(s.lowLabel)}</td><td class="gw-muted" align="right" style="padding:8px 2px 0;font-size:${TYPE.small}px;line-height:1.4;color:${light.muted};text-align:right">${escapeHtml(s.highLabel)}</td></tr></table>`
    : "";
  const textAlign = align === "center" ? "center" : "left";
  return `<p style="margin:0 0 12px;font-weight:600;text-align:${textAlign}">${escapeHtml(s.question)}</p><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="gw-scale${wide}"><tr>${cells}</tr></table>${ends}`;
}

function surveyText(surveyId: string, c: Ctx): string {
  const s = surveyId ? c.asks?.surveys[surveyId] : undefined;
  if (!s) return "";
  const ends = endWords(s);
  return [s.question, ends ? `(${ends})` : "", `Answer here: ${answerUrl(c, surveyId)}`].filter(Boolean).join("\n");
}

function reviewSitesOf(b: { siteIds: string[] }, c: Ctx) {
  return b.siteIds.flatMap((id) => {
    const site = c.asks?.sites[id];
    if (!site) return [];
    // The reader's own link never goes through the tracking hook; a third-party site is a link like any.
    const own = site.kind === "own_page" || site.url === null;
    const href = own ? (c.asks?.urls ? c.asks.urls.testimonial() : `${httpsBase(c.baseUrl)}/t/preview`) : site.url!;
    return [{ id, label: site.buttonLabel, href, own }];
  });
}

function reviewHtml(b: { id: string; siteIds: string[]; align: "left" | "center" }, c: Ctx): string {
  // A third-party link is checked as any link is; the reader's own page is this server's own address.
  const sites = reviewSitesOf(b, c).filter((s) => s.own || isSafeHref(s.href));
  if (sites.length === 0) return "";
  const style = `display:inline-block;background:${c.palette.accent};border-style:solid;border-color:${c.palette.accent};border-width:13px 22px;border-radius:8px;color:${c.palette.onAccent};font-family:${FONTS.body};font-size:${TYPE.button}px;font-weight:600;line-height:1.2;text-decoration:none`;
  const buttons = sites
    .map((s) => {
      const href = s.own ? s.href : c.link(s.href, { blockId: b.id, kind: "button", words: s.label, part: "html" });
      return `<a href="${escapeHtml(href)}" class="gw-button" style="${style};margin:0 6px 10px 0">${escapeHtml(s.label)}</a>`;
    })
    .join(" ");
  return `<div style="text-align:${b.align === "center" ? "center" : "left"}">${buttons}</div>`;
}

function reviewText(b: { id: string; siteIds: string[] }, c: Ctx): string {
  return reviewSitesOf(b, c)
    .filter((s) => s.own || isSafeHref(s.href))
    .map((s) => `${s.label}: ${shownHref(s.own ? s.href : c.link(s.href, { blockId: b.id, kind: "button", words: s.label, part: "text" }))}`)
    .join("\n");
}

function referralUrl(programId: string, c: Ctx): string | null {
  if (!programId || !c.asks?.programs[programId]) return null;
  return c.asks.urls ? c.asks.urls.referral(programId) || null : `${httpsBase(c.baseUrl)}/r/preview`;
}

const REFERRAL_INVITE_LINE = REFERRAL_COPY.inviteLine;

function inviteUrl(programId: string, c: Ctx): string | null {
  if (!programId || !c.asks?.programs[programId]?.invite) return null;
  return c.asks.urls ? (c.asks.urls.invite?.(programId) ?? null) : `${httpsBase(c.baseUrl)}/i/preview`;
}

/** Its address as its own words, so the lint's link check holds. Never through the tracking hook. */
function referralHtml(b: { programId: string; label: string }, c: Ctx): string {
  const url = referralUrl(b.programId, c);
  if (!url) return "";
  const { light } = c.palette;
  const label = b.label ? `<p style="margin:0 0 8px;font-weight:600">${escapeHtml(b.label)}</p>` : "";
  const invite = inviteUrl(b.programId, c);
  const inviteLine = invite ? `<p style="margin:8px 0 0;font-size:${TYPE.small}px;line-height:1.5"><a href="${escapeHtml(invite)}" class="gw-link" style="color:${light.link};text-decoration:underline">${escapeHtml(REFERRAL_INVITE_LINE)}</a></p>` : "";
  return `${label}<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td style="border:1px solid ${light.border};border-radius:8px;padding:12px 14px;font-size:${TYPE.small}px;line-height:1.5;word-break:break-all"><a href="${escapeHtml(url)}" class="gw-link" style="color:${light.link};text-decoration:underline">${escapeHtml(url)}</a></td></tr></table>${inviteLine}`;
}

function referralText(b: { programId: string; label: string }, c: Ctx): string {
  const url = referralUrl(b.programId, c);
  const invite = inviteUrl(b.programId, c);
  return url ? `${b.label || "Your link to share"}: ${url}${invite ? `\n${REFERRAL_INVITE_LINE}: ${invite}` : ""}` : "";
}

export function blockHtml(b: Block | ColumnChild, c: Ctx, width: number): string {
  const { light } = c.palette;
  switch (b.type) {
    case "text":
      return richHtml(b.content.content, c, { blockId: b.id, kind: "text" });
    case "heading": {
      if (!b.content.length) return "";
      const size = b.level === 1 ? TYPE.h1 : TYPE.h2;
      const tag = b.level === 1 ? "h1" : "h2";
      return `<${tag} class="gw-h${b.level}" style="margin:0;font-family:${FONTS.display};font-size:${size}px;line-height:${TYPE.headingLine};font-weight:${b.level === 1 ? 700 : 600};letter-spacing:-0.01em">${inlineHtml(b.content, c, { blockId: b.id, kind: "text" })}</${tag}>`;
    }
    case "image": {
      if (!isSafeImageSrc(b.src)) return "";
      const w = Math.round((width * b.width) / 100);
      const margin = b.align === "center" ? "0 auto" : "0";
      const img = `<img src="${attr(imageSrc(b.src, c.baseUrl))}" alt="${attr(b.alt)}" width="${w}" style="display:block;width:100%;max-width:${w}px;height:auto;margin:${margin};border:0;outline:none;text-decoration:none;border-radius:6px">`;
      return b.href && isSafeHref(b.href) ? `<a href="${escapeHtml(c.link(b.href, { blockId: b.id, kind: "image", words: b.alt, part: "html" }))}" style="text-decoration:none">${img}</a>` : img;
    }
    case "button": {
      const ready = b.label && b.href && isSafeHref(b.href);
      if (!ready && !(c.draft && b.label)) return "";
      const style = `display:inline-block;background:${c.palette.accent};border-style:solid;border-color:${c.palette.accent};border-width:13px 26px;border-radius:8px;color:${c.palette.onAccent};font-family:${FONTS.body};font-size:${TYPE.button}px;font-weight:600;line-height:1.2;text-decoration:none`;
      const inner = ready
        ? `<a href="${escapeHtml(c.link(b.href, { blockId: b.id, kind: "button", words: b.label, part: "html" }))}" class="gw-button" style="${style}">${escapeHtml(b.label)}</a>`
        : `<span style="${style}">${escapeHtml(b.label)}</span>`;
      const margin = b.align === "center" ? "0 auto" : b.align === "right" ? "0 0 0 auto" : "0";
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${alignOf(b.align)}" style="margin:${margin}"><tr><td bgcolor="${c.palette.accent}" style="background:${c.palette.accent};border-radius:8px">${inner}</td></tr></table>`;
    }
    case "divider":
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td class="gw-rule" style="border-top:1px solid ${light.border};font-size:1px;line-height:1px;height:1px">&nbsp;</td></tr></table>`;
    case "spacer": {
      const h = SPACER_HEIGHTS[b.size];
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td height="${h}" style="height:${h}px;font-size:1px;line-height:1px">&nbsp;</td></tr></table>`;
    }
    case "quote": {
      if (!b.content.length) return "";
      const by = b.attribution ? `<p class="gw-muted" style="margin:10px 0 0;font-size:${TYPE.small}px;line-height:1.4;font-style:normal;color:${light.muted}">${escapeHtml(b.attribution)}</p>` : "";
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td style="border-left:3px solid ${c.palette.accent};padding:2px 0 2px 18px"><p style="margin:0;font-size:${TYPE.quote}px;line-height:1.5;font-style:italic">${inlineHtml(b.content, c, { blockId: b.id, kind: "quote" })}</p>${by}</td></tr></table>`;
    }
    case "survey":
      return surveyHtml(b.surveyId, b.align, c);
    case "review":
      return reviewHtml(b, c);
    case "referral":
      return referralHtml(b, c);
    case "html": {
      // Cleaned again and drawn from its tree, never edited as a string.
      const { nodes } = compileHtml(b.html, width);
      if (!htmlDraws(nodes)) return "";
      return drawHtml(nodes, {
        merge: (f) => mergeValue(f, c.values),
        src: (src) => imageSrc(src, c.baseUrl),
        href: (href, words, image) => c.link(href, { blockId: b.id, kind: image ? "image" : "text", words, part: "html" }),
        linkColour: light.link,
      });
    }
    case "columns": {
      const half = Math.floor(width / 2);
      const pad = SPACE.columnGap / 2;
      const column = (blocks: readonly ColumnChild[], side: 0 | 1) => {
        const inner = half - pad;
        const rows = blocks
          .map((child) => ({ child, html: blockHtml(child, c, inner) }))
          .filter((r) => r.html)
          .map((r, i, all) => `<tr><td align="${alignOf(r.child.type === "text" ? r.child.align : "left")}" style="padding:0 0 ${i === all.length - 1 ? 0 : SPACE.paragraph}px${r.child.type === "text" && r.child.align === "center" ? ";text-align:center" : ""}">${r.html}</td></tr>`)
          .join("");
        const padding = side === 0 ? `0 ${pad}px 0 0` : `0 0 0 ${pad}px`;
        // Stacked on a phone, the first column keeps a gap under it and the second none (the row has its own).
        return `<div class="gw-col" style="display:inline-block;width:100%;max-width:50%;min-width:${MIN_COLUMN}px;vertical-align:top"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td class="${side === 0 ? "gw-colpad" : "gw-colpad-end"}" style="padding:${padding}"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rows}</table></td></tr></table></div>`;
      };
      // No space between the two divs: inline-blocks would take it as a gap and wrap. Outlook gets a real table.
      return `<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td width="${half}" valign="top"><![endif]-->${column(b.columns[0].blocks, 0)}<!--[if mso]></td><td width="${half}" valign="top"><![endif]-->${column(b.columns[1].blocks, 1)}<!--[if mso]></td></tr></table><![endif]-->`;
    }
  }
}

export function blockText(b: Block | ColumnChild, c: Ctx): string {
  switch (b.type) {
    case "text":
      return richText(b.content.content, c, { blockId: b.id, kind: "text" });
    case "heading":
      return inlineText(b.content, c, { blockId: b.id, kind: "text" });
    case "image":
      if (!isSafeImageSrc(b.src) || !b.href || !isSafeHref(b.href)) return "";
      return `${b.alt || "Image"} (${shownHref(c.link(b.href, { blockId: b.id, kind: "image", words: b.alt, part: "text" }))})`;
    case "button":
      return b.label && b.href && isSafeHref(b.href) ? `${b.label}: ${shownHref(c.link(b.href, { blockId: b.id, kind: "button", words: b.label, part: "text" }))}` : "";
    case "divider":
      return "----";
    case "spacer":
      return "";
    case "quote": {
      if (!b.content.length) return "";
      const words = inlineText(b.content, c, { blockId: b.id, kind: "quote" })
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      return b.attribution ? `${words}\n> ${b.attribution}` : words;
    }
    case "survey":
      return surveyText(b.surveyId, c);
    case "review":
      return reviewText(b, c);
    case "referral":
      return referralText(b, c);
    case "html": {
      const { nodes } = compileHtml(b.html, contentWidth(c.doc.settings.width));
      if (!htmlDraws(nodes)) return "";
      return drawText(nodes, {
        merge: (f) => mergeValue(f, c.values),
        href: (href, words, image) => c.link(href, { blockId: b.id, kind: image ? "image" : "text", words, part: "text" }),
        shown: shownHref,
      });
    }
    case "columns":
      return [...b.columns[0].blocks, ...b.columns[1].blocks]
        .map((child) => blockText(child, c))
        .filter(Boolean)
        .join("\n\n");
  }
}

/** `forceDark` is for the editor's Dark preview: a browser frame does not pass its scheme into a sandboxed document. */
function styleBlock(p: EmailPalette, forceDark = false, asks = false): string {
  const d = p.dark;
  const dark = (scope: string) =>
    [
      // Only in an email that draws one: every other email is as it was.
      ...(asks ? [`${scope}.gw-score{border-color:${d.border} !important;color:${d.ink} !important}`] : []),
      `${scope}.gw-ground{background:${d.ground} !important}`,
      `${scope}.gw-card{background:${d.surface} !important;border-color:${d.border} !important;color:${d.ink} !important}`,
      `${scope}.gw-link{color:${d.link} !important}`,
      `${scope}.gw-muted{color:${d.muted} !important}`,
      `${scope}.gw-rule{border-color:${d.border} !important}`,
      `${scope}.gw-footer,${scope}.gw-footer-link{color:${d.footer} !important}`,
    ].join("");
  return [
    `@media (max-width:480px){.gw-card{padding:${SPACE.cardYPhone}px ${SPACE.cardXPhone}px !important}.gw-col{display:block !important;max-width:100% !important}.gw-colpad{padding:0 0 ${SPACE.block}px 0 !important}.gw-colpad-end{padding:0 !important}.gw-h1{font-size:${TYPE.h1 - 4}px !important}${asks ? ".gw-scale-wide .gw-scale-cell{display:inline-block !important;width:16.66% !important;padding:0 2px 6px !important;box-sizing:border-box}" : ""}}`,
    forceDark ? dark("") : `@media (prefers-color-scheme:dark){${dark("")}}`,
    // Outlook on the web marks its dark mode on an ancestor rather than answering the media query.
    dark("[data-ogsc] "),
  ].join("");
}

/** Without the name again when the address begins with it. */
function addressLines(ctx: Pick<RenderContext, "company">): string[] {
  const lines = (ctx.company.address ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[0]?.toLowerCase() === ctx.company.name.trim().toLowerCase() ? lines.slice(1) : lines;
}

/** The email's own, unless it still says Growth's own words and the reader's language has its own. */
function footerWordsOf(doc: EmailDocument, ctx: RenderContext): { why: string; unsubscribe: string } {
  const f = doc.settings.footer;
  const own = ctx.footerWords;
  return {
    why: own && f.why === FOOTER_DEFAULTS.why ? own.why : f.why,
    unsubscribe: own && f.unsubscribe === FOOTER_DEFAULTS.unsubscribe ? own.unsubscribe : f.unsubscribe,
  };
}

function footerHtml(doc: EmailDocument, c: Ctx, ctx: RenderContext): string {
  const f = footerWordsOf(doc, ctx);
  const lines = addressLines(ctx).map(escapeHtml);
  const who = `<strong>${escapeHtml(ctx.company.name)}</strong>${lines.length ? `<br>${lines.join("<br>")}` : ""}`;
  const color = c.palette.light.footer;
  return `<tr><td class="gw-footer" align="center" style="padding:26px 28px 4px;font-family:${FONTS.body};font-size:${TYPE.footer}px;line-height:1.6;color:${color};text-align:center"><p style="margin:0 0 10px">${who}</p><p style="margin:0 0 10px">${escapeHtml(f.why)}</p><p style="margin:0"><a href="${escapeHtml(ctx.unsubscribeUrl)}" class="gw-footer-link" style="color:${color};text-decoration:underline">${escapeHtml(f.unsubscribe)}</a></p></td></tr>`;
}

function footerText(doc: EmailDocument, ctx: RenderContext): string {
  const address = addressLines(ctx);
  const f = footerWordsOf(doc, ctx);
  return ["--", ctx.company.name, ...address, "", f.why, `${f.unsubscribe}: ${ctx.unsubscribeUrl}`].join("\n");
}

/**
 * Its alt text is empty, so a screen reader passes over it. Never `display:none`: the lint counts a hidden image as
 * hidden text, and some clients never fetch it.
 */
function pixelRow(src: string): string {
  if (!/^https:\/\/[^\s"<>]+$/i.test(src)) throw new Error("renderEmail: the open pixel's address must be https");
  return `\n<tr><td style="padding:0;font-size:1px;line-height:1px"><img src="${attr(src)}" alt="" width="1" height="1" style="display:block;width:1px;height:1px;border:0;outline:none"></td></tr>`;
}

function contextFor(doc: EmailDocument, ctx: RenderContext, draft: boolean): Ctx {
  return {
    doc,
    palette: paletteFor(doc.settings, ctx.companyAccent),
    values: ctx.values,
    baseUrl: ctx.baseUrl,
    link: ctx.link ?? ((href) => href),
    draft,
    ...(ctx.asks ? { asks: ctx.asks } : {}),
    ...(ctx.booking ? { booking: ctx.booking } : {}),
  };
}

/** An email can never go without it. */
function assertUnsubscribe(url: string): void {
  if (!/^https:\/\/[^\s"<>]+$/i.test(url) && !/^mailto:[^\s"<>]+$/i.test(url)) throw new Error("renderEmail: the unsubscribe address must be https (or mailto)");
}

/** What is unfinished in a draft draws nothing. */
export function renderEmail(doc: EmailDocument, given: RenderContext, opts: { draft?: boolean; forceDark?: boolean; lint?: boolean } = {}): RenderedEmail {
  // No reader, so links go where they were written, no pixel and no reader's asks.
  const archive = given.place === "archive" && given.archive ? given.archive : null;
  const ctx: RenderContext = archive ? { ...given, link: undefined, pixel: undefined, asks: undefined, booking: "none", webCopy: "none" } : given;
  if (!archive) assertUnsubscribe(ctx.unsubscribeUrl);
  const c = contextFor(doc, ctx, opts.draft ?? false);
  const { light } = c.palette;
  const width = contentWidth(doc.settings.width);
  const drawn = doc.blocks
    .filter((b) => shownTo(b.show, ctx.show, ctx.place) && !(archive && ASK_BLOCKS.has(b.type)))
    .map((b) => ({ block: b, html: blockHtml(b, c, width), text: blockText(b, c) }))
    .filter((d) => d.html);
  const rows = drawn
    .map((d, i) => {
      const align = alignOf(d.block.type === "text" || d.block.type === "heading" ? d.block.align : "left");
      const last = i === drawn.length - 1;
      const pad = d.block.type === "divider" ? `${SPACE.block / 2}px 0 ${last ? 0 : SPACE.block * 1.5}px` : `0 0 ${last ? 0 : SPACE.block}px`;
      return `<tr><td align="${align}" style="padding:${pad};text-align:${align}">${d.html}</td></tr>`;
    })
    .join("\n");
  const card = `<tr><td class="gw-card" style="background:${light.surface};border:1px solid ${light.border};border-radius:${SPACE.radius}px;padding:${SPACE.cardY}px ${SPACE.cardX}px;color:${light.ink};font-family:${FONTS.body};font-size:${TYPE.body}px;line-height:${TYPE.bodyLine}"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rows}</table></td></tr>`;
  const logo = doc.settings.logo && ctx.company.logoUrl && /^https:\/\/[^\s"<>]+$/i.test(ctx.company.logoUrl)
    ? `<tr><td align="center" style="padding:0 0 20px"><img src="${attr(ctx.company.logoUrl)}" alt="${attr(ctx.company.name)}" height="40" style="display:block;height:40px;width:auto;max-width:240px;margin:0 auto;border:0"></td></tr>\n`
    : "";
  const title = ctx.subject?.trim() || doc.settings.preheader || ctx.company.name || "Email";
  const webCopyUrl = webCopyUrlOf(doc, ctx);
  const webCopyWords = doc.settings.webCopy?.words ?? "";
  const top = archive ? archiveBarRow(archive, light.footer) : webCopyUrl ? webCopyRow(webCopyWords, webCopyUrl, light.footer) : "";
  const html = emailFrame({
    title,
    preheader: doc.settings.preheader,
    ground: light.ground,
    ink: light.ink,
    width: doc.settings.width,
    rowsHtml: `${top}${logo}${card}\n${archive ? archiveFooterHtml(c, ctx, archive) : footerHtml(doc, c, ctx)}${ctx.pixel ? pixelRow(ctx.pixel) : ""}`,
    style: styleBlock(c.palette, opts.forceDark, drawn.some((d) => d.block.type === "survey")),
    dark: true,
    groundClass: "gw-ground",
  });
  const text = `${[...(webCopyUrl ? [`${webCopyWords}: ${webCopyUrl}`] : []), ...drawn.map((d) => d.text).filter((t) => t.trim()), archive ? archiveFooterText(ctx, archive) : footerText(doc, ctx)].join("\n\n")}\n`;
  // The design passed these checks when the send started, so they are not run again for every reader.
  if (opts.lint === false || archive) return { html, text, findings: [] };

  const whole = lintEmail({ subject: ctx.subject?.trim() || "A subject", html: checked(html, ctx.baseUrl), text });
  const byBlock = new Map<string, LintIssue[]>();
  for (const d of drawn) {
    const issues = lintEmail({ subject: "A subject", html: checked(d.html, ctx.baseUrl), text: d.text || "words" });
    if (issues.length) byBlock.set(d.block.id, issues);
  }
  const footerIssues = lintEmail({ subject: "A subject", html: footerHtml(doc, c, ctx), text: footerText(doc, ctx) });
  const findings = findingsFrom({
    whole,
    byBlock,
    footer: footerIssues,
    subjectGiven: Boolean(ctx.subject?.trim()),
    labels: new Map(doc.blocks.map((b, i) => [b.id, `${BLOCK_LABEL[b.type]} (block ${i + 1})`])),
    unsubscribeKept: html.includes(`href="${escapeHtml(ctx.unsubscribeUrl)}"`) && text.includes(ctx.unsubscribeUrl),
    addressSet: Boolean(ctx.company.address?.trim()),
    preheaderSet: Boolean(doc.settings.preheader),
    empty: drawn.length === 0,
  });
  return { html, text, findings };
}

/** A document from anywhere, read and rendered: its problems are findings a save refuses. `document` is null when it cannot be read. */
export function renderDocument(
  input: unknown,
  ctx: RenderContext,
  opts: CheckOptions & { draft?: boolean; forceDark?: boolean } = {},
): RenderedEmail & { document: EmailDocument | null } {
  const { document, problems } = checkDocument(input, opts);
  const asFindings: Finding[] = problems.map((p) => ({ rule: p.level === "fix" ? "document" : "document.unfinished", level: p.level, sentence: p.sentence, ...(p.blockId ? { blockId: p.blockId } : {}) }));
  if (!document) return { document: null, html: "", text: "", findings: asFindings };
  const rendered = renderEmail(document, ctx, { draft: opts.draft, forceDark: opts.forceDark });
  return { document, ...rendered, findings: [...asFindings, ...rendered.findings] };
}

export function canvasLook(doc: EmailDocument, companyAccent: string | null) {
  const palette = paletteFor(doc.settings, companyAccent);
  return { palette, width: doc.settings.width, contentWidth: contentWidth(doc.settings.width) };
}

export function canvasBlockHtml(doc: EmailDocument, b: Block | ColumnChild, ctx: Pick<RenderContext, "companyAccent" | "baseUrl" | "values" | "asks">, width: number): string {
  return blockHtml(b, { doc, palette: paletteFor(doc.settings, ctx.companyAccent), values: ctx.values, baseUrl: ctx.baseUrl, link: (h) => h, draft: true, ...(ctx.asks ? { asks: ctx.asks } : {}) }, width);
}

export function canvasFooterHtml(doc: EmailDocument, ctx: Pick<RenderContext, "companyAccent" | "baseUrl" | "values" | "company" | "unsubscribeUrl">): string {
  const c: Ctx = { doc, palette: paletteFor(doc.settings, ctx.companyAccent), values: ctx.values, baseUrl: ctx.baseUrl, link: (h) => h, draft: true };
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${footerHtml(doc, c, ctx as RenderContext)}</table>`;
}

export type { RichText };
