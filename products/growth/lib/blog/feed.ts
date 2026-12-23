import { escapeHtml } from "@codefox/shared/email/html.ts";
import { isSafeHref, OWN_IMAGE, type InlineNode, type ListNode, type Paragraph, type PlainInline } from "@/lib/design/document";
import { isPageHref } from "@/lib/pages/document";
import { sha256Base64 } from "@/lib/pages/sha256";
import type { PostBlock, PostDocument } from "./document";
import { blogFeedAddress, blogIndexAddress, END_FORM_BLOCK } from "./render";
import { BLOG_READER_WORDS } from "./words";

/**
 * Each item's `guid` is not an address, so a blog that moves does not show every post again as new. A sign-up form or
 * a guide, which a reader cannot fill in, becomes a link to it. A post kept from search engines is still in the feed:
 * that setting is about search engines.
 */

export const FEED_SIZE = 20;

export interface FeedItem {
  id: string;
  address: string;
  doc: PostDocument;
  /** When it first went live, and when its live version did. */
  first: Date;
  updated: Date;
  categories: readonly string[];
}

export interface FeedContext {
  blog: { name: string; description: string; language: string; address: string; feed: "full" | "summary"; updatedAt: Date };
  forms: Readonly<Record<string, { title: string }>>;
  endFormId: string | null;
  guides?: Readonly<Record<string, { title: string }>>;
  endGuideId?: string | null;
  /** The last time a post was unpublished: a change the remaining items' times do not show. */
  leftAt?: Date | null;
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
export const rfc822 = (at: Date): string => at.toUTCString();
/** The one sequence that would end it, split across two sections. */
const cdata = (html: string) => `<![CDATA[${html.replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

function hrefFor(href: string, post: string): string | null {
  if (href.startsWith("#") && isPageHref(href)) return `${post}${href}`;
  return isSafeHref(href) ? href : null;
}

function inline(nodes: ReadonlyArray<InlineNode | PlainInline>, post: string): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "<br>";
      if (n.type === "mergeField") return escapeHtml(n.attrs.fallback);
      let out = escapeHtml(n.text);
      const marks = "marks" in n ? (n.marks ?? []) : [];
      for (const m of marks) {
        if (m.type === "bold") out = `<strong>${out}</strong>`;
        else if (m.type === "italic") out = `<em>${out}</em>`;
        else if (m.type === "underline") out = `<u>${out}</u>`;
      }
      const link = marks.find((m) => m.type === "link");
      const to = link && link.type === "link" ? hrefFor(link.attrs.href, post) : null;
      return to ? `<a href="${escapeHtml(to)}">${out}</a>` : out;
    })
    .join("");
}

function list(node: ListNode, post: string): string {
  const tag = node.type === "orderedList" ? "ol" : "ul";
  const items = node.content.map((item) => `<li>${item.content.map((n) => (n.type === "paragraph" ? `<p>${inline(n.content ?? [], post)}</p>` : list(n, post))).join("")}</li>`).join("");
  return `<${tag}>${items}</${tag}>`;
}

const rich = (nodes: ReadonlyArray<Paragraph | ListNode>, post: string) =>
  nodes
    .filter((n) => n.type !== "paragraph" || (n.content?.length ?? 0) > 0)
    .map((n) => (n.type === "paragraph" ? `<p>${inline(n.content ?? [], post)}</p>` : list(n, post)))
    .join("");

function picture(src: string, alt: string, caption: string, origin: string): string {
  if (!OWN_IMAGE.test(src)) return "";
  const img = `<img src="${escapeHtml(`${origin}${src}`)}" alt="${escapeHtml(alt)}">`;
  return caption ? `<figure>${img}<figcaption>${escapeHtml(caption)}</figcaption></figure>` : `<p>${img}</p>`;
}

function formLink(formId: string | null | undefined, at: string, ctx: FeedContext, post: string): string {
  if (!formId) return "";
  return `<p><a href="${escapeHtml(`${post}#${at}`)}">${escapeHtml(BLOG_READER_WORDS.formInFeed(ctx.forms[formId]?.title ?? ""))}</a></p>`;
}

function guideLink(guideId: string | null | undefined, at: string, ctx: FeedContext, post: string): string {
  if (!guideId) return "";
  return `<p><a href="${escapeHtml(`${post}#${at}`)}">${escapeHtml(BLOG_READER_WORDS.guideInFeed(ctx.guides?.[guideId]?.title ?? ""))}</a></p>`;
}

function block(b: PostBlock, ctx: FeedContext, post: string, origin: string): string {
  switch (b.type) {
    case "text":
      return rich(b.content.content, post);
    case "heading":
      return b.content.length ? `<${b.level === 1 ? "h2" : "h3"}>${inline(b.content, post)}</${b.level === 1 ? "h2" : "h3"}>` : "";
    case "image":
      return b.src ? picture(b.src, b.alt, b.caption ?? "", origin) : "";
    case "quote":
      return b.content.length ? `<blockquote><p>${inline(b.content, post)}</p>${b.attribution ? `<p>${escapeHtml(b.attribution)}</p>` : ""}</blockquote>` : "";
    case "button": {
      const to = b.label && b.href ? hrefFor(b.href, post) : null;
      return to ? `<p><a href="${escapeHtml(to)}">${escapeHtml(b.label)}</a></p>` : "";
    }
    case "form":
      return formLink(b.formId, b.id, ctx, post);
    case "guide":
      return guideLink(b.guideId, b.id, ctx, post);
    case "divider":
      return "<hr>";
    default:
      return "";
  }
}

export function readerHtml(item: Pick<FeedItem, "address" | "doc">, ctx: FeedContext): string {
  const origin = new URL(item.address).origin;
  const { cover } = item.doc.head;
  const parts = [cover.src ? picture(cover.src, cover.alt, cover.caption, origin) : "", ...item.doc.blocks.map((b) => block(b, ctx, item.address, origin)), ctx.endFormId ? formLink(ctx.endFormId, END_FORM_BLOCK, ctx, item.address) : guideLink(ctx.endGuideId, END_FORM_BLOCK, ctx, item.address)];
  return parts.filter(Boolean).join("\n");
}

export function renderFeed(items: readonly FeedItem[], ctx: FeedContext): string {
  const b = ctx.blog;
  const built = items.reduce((at, i) => (i.updated > at ? i.updated : at), b.updatedAt);
  const entry = (i: FeedItem) =>
    [
      "<item>",
      `<title>${xml(i.doc.head.headline)}</title>`,
      `<link>${xml(i.address)}</link>`,
      `<guid isPermaLink="false">urn:growth-post:${xml(i.id)}</guid>`,
      `<pubDate>${rfc822(i.first)}</pubDate>`,
      ...i.categories.map((c) => `<category>${xml(c)}</category>`),
      i.doc.head.standfirst || i.doc.settings.description ? `<description>${xml(i.doc.head.standfirst || i.doc.settings.description)}</description>` : "",
      b.feed === "full" ? `<content:encoded>${cdata(readerHtml(i, ctx))}</content:encoded>` : "",
      "</item>",
    ]
      .filter(Boolean)
      .join("");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">`,
    "<channel>",
    `<title>${xml(b.name)}</title>`,
    `<link>${xml(blogIndexAddress(b.address))}</link>`,
    // RSS requires a description.
    `<description>${xml(b.description || b.name)}</description>`,
    `<language>${xml(b.language)}</language>`,
    `<lastBuildDate>${rfc822(built)}</lastBuildDate>`,
    `<atom:link href="${xml(blogFeedAddress(b.address))}" rel="self" type="application/rss+xml"/>`,
    ...items.map(entry),
    "</channel>",
    "</rss>",
    "",
  ].join("\n");
}

/** Without the last time a post left, unpublishing the newest post moves the time back and a reader is answered 304. */
export const feedModified = (items: readonly FeedItem[], ctx: Pick<FeedContext, "blog" | "leftAt">): Date =>
  items.reduce((at, i) => (i.updated > at ? i.updated : at), ctx.leftAt && ctx.leftAt > ctx.blog.updatedAt ? ctx.leftAt : ctx.blog.updatedAt);

/** 304 to a reader that sent the same tag back, or, sending none, a time not before the feed's last change. */
export function feedAnswer(body: string, modified: Date, req: { method: string; headers: { get(name: string): string | null } }): { status: 200 | 304; body: string | null; headers: Record<string, string> } {
  const etag = `"${sha256Base64(body).replace(/=+$/, "")}"`;
  const headers = { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=300", etag, "last-modified": modified.toUTCString(), vary: "host" };
  const tags = req.headers.get("if-none-match");
  const since = req.headers.get("if-modified-since");
  const fresh = tags !== null ? tags.split(",").some((t) => t.trim() === "*" || t.trim().replace(/^W\//, "") === etag) : since !== null && !Number.isNaN(Date.parse(since)) && Math.floor(modified.getTime() / 1000) <= Math.floor(Date.parse(since) / 1000);
  if (fresh) return { status: 304, body: null, headers };
  return { status: 200, body: req.method === "HEAD" ? null : body, headers };
}
