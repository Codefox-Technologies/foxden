import { escapeHtml } from "@codefox/shared/email/html.ts";
import { OWN_IMAGE } from "@/lib/design/document";
import type { AnyPageBlock, PageBlock, PageDocument, PageSettings } from "@/lib/pages/document";
import { footerHtml, pageBlockHtml, pageShell, SELECTOR_COMMA, type PageContext, type RenderedPage, type RenderOptions } from "@/lib/pages/render";
import type { PostBlock, PostDocument } from "./document";
import type { BlogLook } from "./look";
import { BLOG_READER_WORDS } from "./words";

/**
 * The `gb-*` stylesheet is appended to the page's, so the policy's one hash still covers it all, and headings go one
 * level down (the headline is the post's `h1`). Client-safe. The structured-data block is written so no value can
 * close its element.
 */

export interface BlogCategoryView {
  id: string;
  name: string;
  slug: string;
  inMenu: boolean;
  archived?: boolean;
  /** Only then is it public, and only then may the menu draw it. */
  onLivePost: boolean;
}

export interface PostContext extends PageContext {
  blog: {
    name: string;
    description?: string;
    look: BlogLook;
    address: string;
    categories: readonly BlogCategoryView[];
  };
  dates?: { first: Date | null; updated: Date | null; timeZone?: string };
  /** By the picture's address, where the image library made one. */
  smalls?: Readonly<Record<string, string>>;
  more?: readonly PostCard[];
}

export interface PostCard {
  id: string;
  address: string;
  headline: string;
  standfirst: string;
  cover: { src: string; alt: string };
  categoryIds: readonly string[];
  first: Date;
}

/** Never `/b/`, which Next sends to `/b`. */
export const blogIndexAddress = (blogAddress: string): string => (/\/b\/$/.test(blogAddress) ? blogAddress.slice(0, -1) : blogAddress);
export const blogFeedAddress = (blogAddress: string): string => `${blogAddress.replace(/\/+$/, "")}/feed.xml`;

export function blogPageSettings(look: BlogLook): PageSettings {
  return {
    title: "",
    description: "",
    image: "",
    icon: look.icon,
    index: look.index,
    language: look.language,
    width: "standard",
    background: look.background,
    accent: look.accent,
    type: look.type,
    header: { show: look.header.show },
    footer: { words: look.footer.words, privacyUrl: look.footer.privacyUrl, address: look.footer.address },
  };
}

export function postAsPage(doc: Pick<PostDocument, "blocks">, look: BlogLook): PageDocument {
  return { version: 1, blocks: doc.blocks as PageBlock[], settings: blogPageSettings(look) };
}

type Rule = readonly [selector: string, body: string];

/** Lists sit on a wider column than the words: an article's words stay at the page's reading width inside it. */
const FRONT = 1180;

/** Phone first, as the page's. */
const POST_RULES: readonly Rule[] = [
  ["::selection", "background:var(--gp-accent);color:var(--gp-on-accent)"],
  [".gb-skip", "position:absolute;left:-10000px;top:auto"],
  [".gb-skip:focus", "position:static;display:inline-block;margin:8px 20px;padding:8px 12px;border-radius:8px;background:var(--gp-surface)"],
  [".gb-front,.gp-header .gb-bar,.gp-footer .gp-wrap", `max-width:${FRONT + 40}px`],
  [".gb-bar", "display:flex;flex-wrap:wrap;align-items:center;gap:0 28px"],
  [".gb-home", "display:inline-flex;align-items:center;min-height:44px;color:inherit;text-decoration:none"],
  [".gb-menu", "display:flex;gap:0 22px;width:100%;overflow-x:auto;scrollbar-width:none"],
  [".gb-menu::-webkit-scrollbar", "display:none"],
  [".gb-menu a", "flex:none;display:inline-flex;align-items:center;min-height:44px;color:var(--gp-ink);text-decoration:underline transparent;text-decoration-thickness:2px;text-underline-offset:7px;font-size:16px;font-weight:600"],
  [".gb-menu a:hover,.gb-menu a[aria-current]", "text-decoration-color:var(--gp-accent)"],
  [".gb-article", "display:flex;flex-direction:column;gap:30px"],
  [".gb-article>.gp-head", "margin-top:14px"],
  [".gb-article>.gp-head+*", "margin-top:-16px"],
  [".gb-article .gp-text", "font-size:18px;line-height:1.68"],
  [".gb-cover+.gp-wrap>.gp-text>p:first-child", "font-size:21px;line-height:1.55"],
  [".gb-article .gp-quote", "padding:10px 0;border-radius:0;background:none"],
  [".gb-article .gp-quote blockquote", "font-size:28px;line-height:1.22;font-weight:750;letter-spacing:-.025em;color:var(--gp-link);text-wrap:balance"],
  [".gb-head", "display:flex;flex-direction:column;gap:16px"],
  // A 44-pixel target that sits as close to the headline as its words: the room above and below is taken back.
  [".gb-section", "align-self:flex-start;display:inline-flex;align-items:center;min-height:44px;margin:-8px 0 -10px;color:var(--gp-link);font-size:16px;font-weight:700;text-decoration:none"],
  [".gb-section:hover", "text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:5px"],
  [".gb-headline", "margin:0;font-size:38px;line-height:1.03;font-weight:800;letter-spacing:-.035em;text-wrap:balance"],
  [".gb-standfirst", "margin:0;max-width:34em;font-size:20px;line-height:1.45;color:var(--gp-muted);text-wrap:pretty"],
  [".gb-byline", "display:flex;align-items:center;gap:14px;margin-top:6px;font-size:15px;line-height:1.45"],
  [".gb-byline-picture", "flex:none;width:48px;height:48px;border-radius:50%;object-fit:cover"],
  [".gb-initials", "display:grid;place-items:center;background:var(--gp-tint);color:var(--gp-link);font-weight:750;letter-spacing:.01em"],
  [".gb-byline p", "margin:0"],
  [".gb-byline-name", "font-weight:700"],
  [".gb-byline-about,.gb-date", "color:var(--gp-muted)"],
  [".gb-cover", "margin-top:0;margin-bottom:0"],
  [".gb-cover img", "display:block;width:100%;height:auto;border-radius:16px"],
  [".gb-caption", "margin:12px 0 0;font-size:15px;line-height:1.5;color:var(--gp-muted)"],
  [".gb-h3", "margin:0;font-size:21px;line-height:1.25;font-weight:740;letter-spacing:-.014em"],
  [".gb-end", "padding-top:16px"],
  [".gb-end>.gp-form-card,.gb-end>*>.gp-form-card", "border:0;border-radius:20px;background:var(--gp-tint);box-shadow:none"],
  [".gb-end .gp-form-head .gp-h2", "font-size:30px;line-height:1.06;font-weight:800;letter-spacing:-.03em"],
  [".gb-end .gp-form-intro,.gb-end .gp-fine,.gb-end .gp-optional,.gb-end .gp-check-about", "color:var(--gp-ink)"],
  [".gb-intro", "display:flex;flex-direction:column;gap:14px;padding-top:12px;padding-bottom:4px"],
  [".gb-intro .gb-headline", "font-size:46px;line-height:.98;letter-spacing:-.04em"],
  [".gb-intro p", "margin:0;max-width:26em;font-size:19px;line-height:1.45;color:var(--gp-muted);text-wrap:pretty"],
  [".gb-grid", "display:grid;gap:40px;margin:0;padding:0;list-style:none"],
  [".gb-card", "position:relative;display:flex;flex-direction:column;gap:18px;min-width:0"],
  [".gb-card-picture", "display:block;overflow:hidden;border-radius:16px;background:var(--gp-wash)"],
  [".gb-card img", "display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:cover"],
  [".gb-card-words", "display:flex;flex-direction:column;gap:9px;min-width:0"],
  [".gb-card-section", "font-size:15px;font-weight:700;color:var(--gp-link)"],
  [".gb-card-title", "margin:0;font-size:24px;line-height:1.14;font-weight:780;letter-spacing:-.022em;text-wrap:balance"],
  [".gb-card-title a", "color:inherit;text-decoration:underline transparent;text-decoration-thickness:2px;text-underline-offset:4px"],
  [".gb-card-title a::after", "content:'';position:absolute;top:0;right:0;bottom:0;left:0;border-radius:16px"],
  [".gb-card-title a:hover", "text-decoration-color:currentColor"],
  [".gb-card-title a:focus-visible", "outline:none"],
  [".gb-card:focus-within", "outline:3px solid var(--gp-focus);outline-offset:6px;border-radius:16px"],
  [".gb-card-line", "margin:0;color:var(--gp-muted);font-size:17px;line-height:1.5;text-wrap:pretty"],
  [".gb-card-date", "font-size:15px;color:var(--gp-muted)"],
  [".gb-lead", "gap:0;overflow:hidden;border-radius:20px;background:var(--gp-accent);color:var(--gp-on-accent)"],
  [".gb-lead .gb-card-picture", "border-radius:0"],
  [".gb-lead .gb-card-words", "gap:14px;padding:26px 24px 30px"],
  [".gb-lead .gb-card-title", "font-size:32px;line-height:1.05;font-weight:800;letter-spacing:-.032em"],
  [".gb-lead :is(.gb-card-section,.gb-card-line,.gb-card-date)", "color:inherit"],
  [".gb-more", "display:flex;flex-direction:column;gap:28px;margin-top:24px"],
  [".gb-more .gb-card-title", "font-size:21px"],
  [".gb-pager", "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px 24px"],
  [".gb-pager a", "display:inline-flex;align-items:center;min-height:48px;padding:0 22px;border-radius:999px;background:var(--gp-tint);color:var(--gp-ink);font-weight:700;text-decoration:none"],
  [".gb-pager a:hover", "background:var(--gp-accent);color:var(--gp-on-accent)"],
  [".gb-pager span", "color:var(--gp-muted);font-size:15px"],
];

/** What is left over at the end of rows of three: a last pair's first card, and a last card alone. */
const ROWS = [".gb-lead~.gb-card:nth-child(3n+2)", ".gb-grid:not(:has(.gb-lead))>.gb-card:nth-child(3n+1)"] as const;
const PAIR = ROWS.map((card) => `${card}:nth-last-child(2)`);
const LONE = ROWS.map((card) => `${card}:last-child`);

const POST_WIDE: readonly Rule[] = [
  [".gb-front,.gp-header .gb-bar,.gp-footer .gp-wrap", `max-width:${FRONT + 64}px`],
  [".gb-menu", "width:auto;margin-left:auto"],
  [".gb-article", "gap:38px"],
  [".gb-article .gp-text", "font-size:19px;line-height:1.7"],
  [".gb-cover+.gp-wrap>.gp-text>p:first-child", "font-size:23px;line-height:1.5"],
  [".gb-article .gp-quote", "padding:22px 0"],
  [".gb-article .gp-quote blockquote", "font-size:38px;line-height:1.14"],
  [".gb-head", "gap:20px;padding-top:20px"],
  [".gb-headline", "font-size:60px;line-height:1"],
  [".gb-standfirst", "font-size:24px;line-height:1.4"],
  [".gb-cover img", "max-height:600px;object-fit:cover;border-radius:20px"],
  [".gb-h3", "font-size:23px"],
  [".gb-end", `max-width:${FRONT + 64}px;padding-top:32px`],
  [".gb-end>.gp-form-card,.gb-end>*>.gp-form-card", "display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);align-items:start;gap:0 72px;padding:56px;border-radius:24px"],
  [".gb-end .gp-form-card>*", "grid-column:2"],
  [".gb-end .gp-form-card>:is(.gp-form-head,.gp-guide-cover)", "grid-column:1"],
  [".gb-end .gp-form-card>form", "grid-row:1/span 3"],
  [".gb-end .gp-guide-cover", "margin:0 0 28px;border-radius:14px"],
  [".gb-end .gp-form-head .gp-h2", "font-size:42px"],
  [".gb-end .gp-form-intro", "margin-top:16px;font-size:19px"],
  [".gb-intro", "flex-direction:row;align-items:flex-end;justify-content:space-between;gap:24px 64px;padding-top:36px;padding-bottom:16px"],
  [".gb-intro .gb-headline", "max-width:11em;font-size:clamp(56px,6.4vw,84px);line-height:.94"],
  [".gb-intro p", "flex:0 1 22em;padding-bottom:6px;font-size:21px"],
  // Six tracks, so a row holds three cards, two wide ones, or one laid on its side: never a lone card beside an empty
  // half.
  [".gb-grid", "grid-template-columns:repeat(6,minmax(0,1fr));gap:56px 32px"],
  [".gb-card", "grid-column:span 2"],
  [".gb-grid>.gb-lead", "grid-column:1/-1;display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);border-radius:24px"],
  [".gb-lead:not(:has(.gb-card-picture))", "grid-template-columns:minmax(0,1fr)"],
  [".gb-lead img", "height:100%;min-height:460px;aspect-ratio:auto"],
  [".gb-lead .gb-card-words", "gap:18px;padding:clamp(28px,3.4vw,48px)"],
  [".gb-lead .gb-card-title", "font-size:clamp(32px,3.4vw,46px);line-height:1.02"],
  [".gb-lead .gb-card-line", "font-size:clamp(17px,1.5vw,20px)"],
  [".gb-lead .gb-card-date", "margin-top:auto"],
  [PAIR.map((first) => `${first},${first}+.gb-card`).join(), "grid-column:span 3"],
  [LONE.join(), "grid-column:1/-1;display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);align-items:center;gap:0 48px"],
  [LONE.map((card) => `${card} img`).join(), "aspect-ratio:16/9"],
  [LONE.map((card) => `${card} .gb-card-title`).join(), "font-size:clamp(28px,2.9vw,38px);line-height:1.05"],
  [".gb-more", "margin-top:48px;gap:36px"],
  [".gb-more .gb-card-title", "font-size:24px"],
];

/** On the served blog only, and only for a reader whose system allows it. */
const POST_MOTION = [
  "@media (prefers-reduced-motion:no-preference){",
  ".gb-card img{transition:transform .7s cubic-bezier(.22,1,.36,1)}",
  ".gb-menu a,.gb-card-title a{transition:text-decoration-color .18s ease}",
  ".gb-pager a{transition:background-color .18s ease,color .18s ease}",
  "@media (hover:hover){.gb-card:hover img{transform:scale(1.035)}}",
  "@supports (animation-timeline:scroll()){.gb-article::before{content:'';position:fixed;z-index:3;top:0;left:0;right:0;height:4px;background:var(--gp-accent);transform-origin:0 50%;animation:gb-read linear both;animation-timeline:scroll(root)}",
  "@keyframes gb-read{from{transform:scaleX(0)}to{transform:scaleX(1)}}}",
  "}",
].join("");

/** The window's 820 pixels (its two-sided panels need more than a page's 720), or the editor's canvas's own 520. */
const TURN = { front: 820, canvas: 520 } as const;

const scoped = (rules: readonly Rule[], scope: string | null) =>
  rules
    .map(([selector, body]) => `${scope ? selector.split(SELECTOR_COMMA).map((part) => `.${scope} ${part}`).join(",") : selector}{${body}}`)
    .join("");

export function postStyle(scope: string | null = null): string {
  const up = scope ? `@container gpcanvas (min-width:${TURN.canvas}px){${scoped(POST_WIDE, scope)}}` : `@media (min-width:${TURN.front}px){${scoped(POST_WIDE, null)}}`;
  return `${scoped(POST_RULES, scope)}${up}${scope ? "" : POST_MOTION}`;
}

export const postHeadingClass = (level: 1 | 2): string => (level === 1 ? "gp-h2" : "gb-h3");

const attr = (value: string) => escapeHtml(value);
const imageUrl = (src: string): string | null => (OWN_IMAGE.test(src) ? src : null);
const ALIGN = { left: "", center: " gp-center", right: " gp-right" } as const;

function inlineWords(nodes: ReadonlyArray<{ type: string; text?: string }>): string {
  return nodes.map((n) => (n.type === "text" ? escapeHtml(n.text ?? "") : n.type === "hardBreak" ? "<br>" : "")).join("");
}

export function postBlockHtml(doc: Pick<PostDocument, "blocks">, block: PostBlock, ctx: PageContext, opts: RenderOptions = { draft: true }, look?: BlogLook): string {
  if (block.type === "heading") {
    if (!block.content.length) return "";
    const tag = block.level === 1 ? "h2" : "h3";
    return `<${tag} class="${postHeadingClass(block.level)} gp-prose${ALIGN[block.align] ?? ""}">${inlineWords(block.content)}</${tag}>`;
  }
  return pageBlockHtml({ blocks: doc.blocks as PageBlock[], ...(look ? { settings: blogPageSettings(look) } : {}) }, block as AnyPageBlock, ctx, opts);
}

/** On the given clock, else UTC: never the server's own, which would make a post's day depend on where it is served. */
function dayWords(at: Date, language: string, timeZone: string = "UTC"): string {
  try {
    // A bare "en" reads dates the British way, as the rest of the product does.
    return new Intl.DateTimeFormat(language.toLowerCase() === "en" ? "en-GB" : language, { day: "numeric", month: "long", year: "numeric", timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(at);
  }
}

export function postSection(doc: Pick<PostDocument, "head">, categories: readonly BlogCategoryView[]): BlogCategoryView | null {
  const first = doc.head.categoryIds[0];
  const found = first ? categories.find((c) => c.id === first) : undefined;
  return found && !found.archived ? found : null;
}

export const categoryAddress = (blogAddress: string, slug: string): string => `${blogAddress.replace(/\/+$/, "")}/category/${slug}`;

/** The first thing on the screen, so it loads at once. `wrap: false` draws the figure alone, for the editor's canvas. */
export function postCoverHtml(doc: Pick<PostDocument, "head">, ctx: Pick<PageContext, "images">, opts: { wrap?: boolean } = {}): string {
  const { src, alt, caption } = doc.head.cover;
  const url = imageUrl(src);
  if (!url) return "";
  const size = ctx.images?.[src];
  const dims = size ? ` width="${Math.round(size.width)}" height="${Math.round(size.height)}"` : "";
  return `<figure class="${opts.wrap === false ? "gb-cover" : "gp-wrap gb-front gb-cover"}"><img src="${attr(url)}" alt="${attr(alt)}"${dims} fetchpriority="high" decoding="async">${caption ? `<figcaption class="gb-caption">${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
}

/** At 230 words a minute; none under a minute. */
function readingTime(blocks: PostDocument["blocks"] | undefined, language: string): string {
  let words = 0;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const node = v as Record<string, unknown>;
    if (node.type === "text" && typeof node.text === "string") words += node.text.split(/\s+/).filter(Boolean).length;
    else Object.values(node).forEach(walk);
  };
  walk(blocks ?? []);
  const minutes = Math.round(words / 230);
  if (minutes < 1) return "";
  if (/^en\b/.test(language)) return `${minutes} minute read`;
  const asked = (l: string) => new Intl.NumberFormat(l, { style: "unit", unit: "minute", unitDisplay: "long" }).format(minutes);
  try {
    return asked(language);
  } catch {
    return asked("en");
  }
}

const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return [parts[0], parts.length > 1 ? parts.at(-1) : ""].map((w) => [...(w ?? "")][0] ?? "").join("").toUpperCase();
};

export function postBylineHtml(doc: Pick<PostDocument, "head"> & Partial<Pick<PostDocument, "blocks">>, ctx: Pick<PostContext, "blog" | "dates">): string {
  const b = doc.head.byline;
  const picture = imageUrl(b.picture) ? `<img class="gb-byline-picture" src="${attr(b.picture)}" alt="" width="48" height="48" loading="lazy" decoding="async">` : b.name.trim() ? `<span class="gb-byline-picture gb-initials" aria-hidden="true">${escapeHtml(initials(b.name))}</span>` : "";
  const first = ctx.dates?.first ?? null;
  const updated = ctx.dates?.updated ?? null;
  const zone = ctx.dates?.timeZone;
  const lang = ctx.blog.look.language;
  const day = first ? `<time datetime="${first.toISOString()}">${escapeHtml(dayWords(first, lang, zone))}</time>` : "";
  const later = first && updated && dayWords(updated, lang, zone) !== dayWords(first, lang, zone) ? ` (updated <time datetime="${updated.toISOString()}">${escapeHtml(dayWords(updated, lang, zone))}</time>)` : "";
  const read = readingTime(doc.blocks, lang);
  const words = [b.name ? `<p class="gb-byline-name">${escapeHtml(b.name)}</p>` : "", b.about ? `<p class="gb-byline-about">${escapeHtml(b.about)}</p>` : "", day || read ? `<p class="gb-date">${[day ? `${day}${later}` : "", escapeHtml(read)].filter(Boolean).join(", ")}</p>` : ""].join("");
  if (!words) return "";
  return `<div class="gb-byline">${picture}<div>${words}</div></div>`;
}

export function postHeadHtml(doc: Pick<PostDocument, "head"> & Partial<Pick<PostDocument, "blocks">>, ctx: Pick<PostContext, "blog" | "dates">): string {
  const section = postSection(doc, ctx.blog.categories);
  const sectionLink = section ? `<a class="gb-section" href="${attr(categoryAddress(ctx.blog.address, section.slug))}">${escapeHtml(section.name)}</a>` : "";
  const standfirst = doc.head.standfirst ? `<p class="gb-standfirst">${escapeHtml(doc.head.standfirst)}</p>` : "";
  return `<div class="gp-wrap gb-front gb-head">${sectionLink}<h1 class="gb-headline">${escapeHtml(doc.head.headline)}</h1>${standfirst}${postBylineHtml(doc, ctx)}</div>`;
}

export function blogHeaderHtml(ctx: PostContext): string {
  if (!ctx.blog.look.header.show) return "";
  const logo = ctx.company.logoUrl && /^\/api\/public\/logo\?v=[0-9a-f]{16}$/.test(ctx.company.logoUrl);
  const name = ctx.company.name || ctx.blog.name;
  const mark = logo ? `<img class="gp-logo" src="${attr(ctx.company.logoUrl!)}" alt="${attr(name)}">` : `<span class="gp-company">${escapeHtml(name)}</span>`;
  // Only what a live post names is public: a new category shows nowhere.
  const menu = ctx.blog.categories.filter((c) => c.inMenu && !c.archived && c.onLivePost);
  const nav = menu.length ? `<nav class="gb-menu" aria-label="Categories">${menu.map((c) => `<a href="${attr(categoryAddress(ctx.blog.address, c.slug))}">${escapeHtml(c.name)}</a>`).join("")}</nav>` : "";
  return `<header class="gp-header"><div class="gp-wrap gb-bar"><a class="gb-home" href="${attr(blogIndexAddress(ctx.blog.address))}">${mark}</a>${nav}</div></header>`;
}

/** Its own size, so the card keeps its room, and lazy unless it is the first thing on the screen. */
function cardPicture(card: PostCard, ctx: Pick<PostContext, "images" | "smalls">, eager: boolean): string {
  const url = imageUrl(card.cover.src);
  if (!url) return "";
  const size = ctx.images?.[card.cover.src];
  const small = ctx.smalls?.[card.cover.src];
  const set = small && size && size.width > 640 ? ` srcset="${attr(small)} 640w, ${attr(url)} ${Math.round(size.width)}w" sizes="(min-width: 820px) 60vw, 100vw"` : "";
  const dims = size ? ` width="${Math.round(size.width)}" height="${Math.round(size.height)}"` : "";
  return `<img src="${attr(url)}"${set} alt=""${dims}${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`;
}

export function postCardHtml(card: PostCard, ctx: Pick<PostContext, "images" | "smalls" | "blog">, opts: { lead?: boolean; eager?: boolean; line?: boolean; heading?: "h2" | "h3" } = {}): string {
  const h = opts.heading ?? "h2";
  const section = postSection({ head: { categoryIds: [...card.categoryIds] } } as Pick<PostDocument, "head">, ctx.blog.categories);
  const lang = ctx.blog.look.language;
  const picture = cardPicture(card, ctx, Boolean(opts.eager));
  const words = [
    section ? `<span class="gb-card-section">${escapeHtml(section.name)}</span>` : "",
    `<${h} class="gb-card-title"><a href="${attr(card.address)}">${escapeHtml(card.headline || "Untitled post")}</a></${h}>`,
    opts.line !== false && card.standfirst ? `<p class="gb-card-line">${escapeHtml(card.standfirst)}</p>` : "",
    `<time class="gb-card-date" datetime="${card.first.toISOString()}">${escapeHtml(dayWords(card.first, lang))}</time>`,
  ].join("");
  return `<li class="gb-card${opts.lead ? " gb-lead" : ""}">${picture ? `<span class="gb-card-picture">${picture}</span>` : ""}<div class="gb-card-words">${words}</div></li>`;
}

export function moreFromHtml(ctx: PostContext): string {
  const cards = ctx.more ?? [];
  if (!cards.length) return "";
  const title = BLOG_READER_WORDS.more(ctx.blog.name);
  return `<section class="gp-wrap gb-front gb-more" aria-labelledby="more-from"><h2 class="gp-h2" id="more-from">${escapeHtml(title)}</h2><ul class="gb-grid">${cards.map((c) => postCardHtml(c, ctx, { line: false, heading: "h3" })).join("")}</ul></section>`;
}

/**
 * No value can close the element or start markup inside it: `<`, `>`, `&` and the two line separators JavaScript
 * reads as line ends are escaped.
 */
export function jsonLdScript(value: unknown): string {
  const json = JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<script type="application/ld+json">${json}</script>`;
}

const absolute = (ctx: Pick<PageContext, "address">, path: string): string => `${new URL(ctx.address).origin}${path}`;

/** Its author is the company when the byline is the company's name or empty. */
export function postStructuredData(doc: PostDocument, ctx: PostContext): Record<string, unknown> {
  const h = doc.head;
  const company = ctx.company.name || ctx.blog.name;
  const byline = h.byline.name.trim();
  const section = postSection(doc, ctx.blog.categories);
  const cover = imageUrl(h.cover.src);
  const logo = ctx.company.logoUrl && /^\/api\/public\/logo\?v=[0-9a-f]{16}$/.test(ctx.company.logoUrl) ? absolute(ctx, ctx.company.logoUrl) : null;
  const first = ctx.dates?.first ?? null;
  const updated = ctx.dates?.updated ?? first;
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: h.headline,
    ...(doc.settings.description || h.standfirst ? { description: doc.settings.description || h.standfirst } : {}),
    ...(cover ? { image: [absolute(ctx, cover)] } : {}),
    ...(first ? { datePublished: first.toISOString() } : {}),
    ...(updated ? { dateModified: updated.toISOString() } : {}),
    author: byline && byline !== company ? { "@type": "Person", name: byline } : { "@type": "Organization", name: company },
    publisher: { "@type": "Organization", name: company, ...(logo ? { logo: { "@type": "ImageObject", url: logo } } : {}) },
    mainEntityOfPage: { "@type": "WebPage", "@id": ctx.address },
    ...(section ? { articleSection: section.name } : {}),
    inLanguage: ctx.blog.look.language,
  };
}

const feedLink = (ctx: Pick<PostContext, "blog">): string => `<link rel="alternate" type="application/rss+xml" title="${attr(ctx.blog.name)}" href="${attr(blogFeedAddress(ctx.blog.address))}">`;

export function postHeadLines(doc: PostDocument, ctx: PostContext): string[] {
  const section = postSection(doc, ctx.blog.categories);
  const first = ctx.dates?.first ?? null;
  const updated = ctx.dates?.updated ?? null;
  return [
    first ? `<meta property="article:published_time" content="${first.toISOString()}">` : "",
    updated ? `<meta property="article:modified_time" content="${updated.toISOString()}">` : "",
    section ? `<meta property="article:section" content="${attr(section.name)}">` : "",
    feedLink(ctx),
    jsonLdScript(postStructuredData(doc, ctx)),
  ].filter(Boolean);
}

export interface PostRenderOptions extends RenderOptions {
  endFormId?: string | null;
  endGuideId?: string | null;
}

export function postArticleHtml(doc: PostDocument, ctx: PostContext, opts: PostRenderOptions = {}): string {
  const shown: RenderOptions = { draft: opts.draft, preview: opts.preview, noScript: opts.noScript };
  const blocks = doc.blocks
    .map((b) => {
      const inner = postBlockHtml(doc, b, ctx, shown, ctx.blog.look);
      return inner ? `<div class="gp-wrap${b.type === "heading" ? " gp-head" : ""}" id="${attr(b.id)}">${inner}</div>` : "";
    })
    .filter(Boolean)
    .join("\n");
  const endForm =
    opts.endFormId && ctx.forms[opts.endFormId]
      ? pageBlockHtml({ blocks: [], settings: blogPageSettings(ctx.blog.look) }, { type: "form", id: END_FORM_BLOCK, formId: opts.endFormId, showTitle: true, style: "card" } as AnyPageBlock, ctx, shown)
      : opts.endGuideId && ctx.guides?.[opts.endGuideId]
        ? pageBlockHtml({ blocks: [], settings: blogPageSettings(ctx.blog.look) }, endGuideBlock(opts.endGuideId) as AnyPageBlock, ctx, shown)
        : "";
  return `<article class="gb-article">\n${postHeadHtml(doc, ctx)}\n${postCoverHtml(doc, ctx)}\n${blocks}${endForm ? `\n<div class="gp-wrap gb-end" id="${END_FORM_BLOCK}">${endForm}</div>` : ""}\n</article>`;
}

const endGuideBlock = (guideId: string) => ({ type: "guide", id: END_FORM_BLOCK, guideId, style: "card", showCover: true }) as const;

/** Where an answer without script comes back to (`#end`). */
export const END_FORM_BLOCK = "end";

/** `opts.preview`: nothing posts, and its pictures may come from the app's own address. */
export function renderPost(doc: PostDocument, ctx: PostContext, opts: PostRenderOptions = {}): RenderedPage {
  // It counts as one of the post's blocks: the guide's style rules are written only into a page that offers one.
  const endGuide = !(opts.endFormId && ctx.forms[opts.endFormId]) && opts.endGuideId && ctx.guides?.[opts.endGuideId] ? opts.endGuideId : null;
  const asPage = postAsPage(doc, ctx.blog.look);
  const page = endGuide ? { ...asPage, blocks: [...asPage.blocks, endGuideBlock(endGuide) as unknown as PageBlock] } : asPage;
  const s = doc.settings;
  const title = `${s.title || doc.head.headline || "Untitled post"} | ${ctx.blog.name}`;
  const card = s.image || doc.head.cover.src;
  const formIds = [...doc.blocks.flatMap((b) => (b.type === "form" && b.formId ? [b.formId] : [])), ...(opts.endFormId ? [opts.endFormId] : [])];
  // Only on the post a visitor gets, and never for the practice Pampas, which serves none.
  const formsShown = !opts.preview && !opts.draft && !ctx.practicePampas && formIds.some((id) => ctx.forms[id]?.state === "open");
  // The guides' pinned script goes only while one takes requests.
  const guideIds = [...doc.blocks.flatMap((b) => (b.type === "guide" && b.guideId ? [b.guideId] : [])), ...(!opts.endFormId && opts.endGuideId ? [opts.endGuideId] : [])];
  const guidesShown = guideIds.some((id) => ctx.guides?.[id]?.state === "open") && ctx.guide !== "done";
  const captchaOn = guideIds.some((id) => ctx.guides?.[id]?.captcha) && Boolean(ctx.captcha);
  const footer = footerHtml(page, ctx);
  const more = moreFromHtml(ctx);
  return pageShell({
    doc: page,
    page: ctx,
    title,
    description: s.description || doc.head.standfirst,
    image: card && imageUrl(card) ? `${new URL(ctx.address).origin}${card}` : null,
    index: s.index && ctx.blog.look.index,
    body: `<a class="gb-skip" href="#post">${BLOG_READER_WORDS.skip}</a>\n${blogHeaderHtml(ctx)}\n<main class="gp-main" id="post">\n${postArticleHtml(doc, ctx, opts)}${more ? `\n${more}` : ""}\n</main>\n${footer}`,
    script: formsShown && !opts.noScript,
    guideScript: guidesShown && !opts.noScript,
    frames: false,
    captchaScript: captchaOn ? ctx.captcha!.script : null,
    preview: Boolean(opts.preview || opts.draft),
    ogType: "article",
    siteName: ctx.blog.name,
    extraHead: postHeadLines(doc, ctx),
    extraStyle: postStyle(),
  });
}

export interface PostListPage {
  cards: readonly PostCard[];
  page: number;
  pages: number;
}

/** Page 1 without `?page=`. */
export const listPageAddress = (address: string, page: number): string => (page > 1 ? `${address}?page=${page}` : address);

function pagerHtml(list: PostListPage, address: string): string {
  if (list.pages <= 1) return "";
  const newer = list.page > 1 ? `<a href="${attr(listPageAddress(address, list.page - 1))}" rel="prev">${BLOG_READER_WORDS.newer}</a>` : "<span></span>";
  const older = list.page < list.pages ? `<a href="${attr(listPageAddress(address, list.page + 1))}" rel="next">${BLOG_READER_WORDS.older}</a>` : "<span></span>";
  return `<nav class="gp-wrap gb-front gb-pager" aria-label="${attr(BLOG_READER_WORDS.pageOf(list.page, list.pages))}">${newer}<span>${escapeHtml(BLOG_READER_WORDS.pageOf(list.page, list.pages))}</span>${older}</nav>`;
}

function blogPage(ctx: PostContext, input: { title: string; description: string; index: boolean; main: string; skip?: boolean }): RenderedPage {
  const page: PageDocument = { version: 1, blocks: [], settings: blogPageSettings(ctx.blog.look) };
  const image = ctx.blog.look.image && imageUrl(ctx.blog.look.image) ? absolute(ctx, ctx.blog.look.image) : null;
  return pageShell({
    doc: page,
    page: ctx,
    title: input.title,
    description: input.description,
    image,
    index: input.index && ctx.blog.look.index,
    body: `${input.skip ? `<a class="gb-skip" href="#posts">${BLOG_READER_WORDS.skipList}</a>\n` : ""}${blogHeaderHtml(ctx)}\n<main class="gp-main" id="posts">\n${input.main}\n</main>\n${footerHtml(page, ctx)}`,
    script: false,
    frames: false,
    captchaScript: null,
    siteName: ctx.blog.name,
    extraHead: [feedLink(ctx)],
    extraStyle: postStyle(),
  });
}

export function renderIndex(list: PostListPage, ctx: PostContext): RenderedPage {
  const index = blogIndexAddress(ctx.blog.address);
  const intro = `<div class="gp-wrap gb-front gb-intro"><h1 class="gb-headline">${escapeHtml(ctx.blog.name)}</h1>${ctx.blog.description ? `<p>${escapeHtml(ctx.blog.description)}</p>` : ""}</div>`;
  const cards = list.cards.map((c, i) => postCardHtml(c, ctx, { lead: list.page === 1 && i === 0, eager: i === 0 })).join("");
  return blogPage(ctx, {
    title: list.page > 1 ? `${ctx.blog.name} | ${BLOG_READER_WORDS.pageOf(list.page, list.pages)}` : ctx.blog.name,
    description: ctx.blog.description ?? "",
    index: true,
    skip: true,
    main: `${intro}\n<div class="gp-wrap gb-front"><ul class="gb-grid">${cards}</ul></div>\n${pagerHtml(list, index)}`,
  });
}

export function renderCategory(category: { name: string; slug: string; description: string }, list: PostListPage, ctx: PostContext): RenderedPage {
  const address = categoryAddress(ctx.blog.address, category.slug);
  const intro = `<div class="gp-wrap gb-front gb-intro"><h1 class="gb-headline">${escapeHtml(category.name)}</h1>${category.description ? `<p>${escapeHtml(category.description)}</p>` : ""}</div>`;
  const cards = list.cards.map((c, i) => postCardHtml(c, ctx, { eager: i === 0 })).join("");
  return blogPage(ctx, {
    title: `${category.name}${list.page > 1 ? ` | ${BLOG_READER_WORDS.pageOf(list.page, list.pages)}` : ""} | ${ctx.blog.name}`,
    description: category.description || (ctx.blog.description ?? ""),
    index: true,
    skip: true,
    main: `${intro}\n<div class="gp-wrap gb-front"><ul class="gb-grid">${cards}</ul></div>\n${pagerHtml(list, address)}`,
  });
}

/** Never listed. */
export function renderBlogNotice(ctx: PostContext, words: { title: string; body: string }): RenderedPage {
  return blogPage(ctx, {
    title: `${words.title} | ${ctx.blog.name}`,
    description: "",
    index: false,
    main: `<div class="gp-wrap gp-notice"><h1 class="gp-h1">${escapeHtml(words.title)}</h1><p>${escapeHtml(words.body)}</p></div>`,
  });
}
