import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, count, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { blogCategories, blogPosts, blogPostVersions, images } from "@/lib/db/schema";
import { OWN_IMAGE } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { captchaPublic } from "@/lib/forms/guards";
import { honeypotName, startStamp } from "@/lib/forms/tokens";
import type { PageDocument } from "@/lib/pages/document";
import { domainForHost, markServed, mayBePageDomain } from "@/lib/pages/domains";
import { visitorHost } from "@/lib/pages/visitor-host";
import { formViews, guideViews } from "@/lib/pages/findings";
import { shownDocument } from "@/lib/pages/quotes";
import { GUIDE_STATES } from "@/lib/pages/render";
import { noticeResponse, SITE_LIMITS } from "@/lib/pages/serve";
import { countAfter } from "@/lib/pages/visits";
import { TOO_MANY } from "@/lib/pages/words";
import { getBlog } from "./blog";
import { blogSiteFor, postContextFor, postFormIds, postGuideIds, type BlogSite } from "./context";
import type { PostDocument } from "./document";
import { FEED_SIZE, feedAnswer, feedModified, renderFeed, type FeedItem } from "./feed";
import { blogIndexAddress, categoryAddress, listPageAddress, postSection, renderBlogNotice, renderCategory, renderIndex, renderPost, type PostCard, type PostContext } from "./render";
import { blogSitemapUrls, sitemapUrl, urlsetOpen } from "./sitemap";
import { countBlogView } from "./visits";
import { BLOG_READER_WORDS } from "./words";
import { liveLanguagesOfPost } from "./translations";
import { askedLanguage, readsAsProgram, sentOn } from "@/lib/languages/pick";

/**
 * Only a live version is ever drawn: never a draft, a scheduled version, or one a tool asked for. No session is read
 * (a session cookie's presence only stops a member's own look being counted). The per-address limit comes first; a
 * view is counted after the answer has gone.
 */

export const BLOG_SERVE_LIMITS = { feed: { max: 120, windowMs: 60_000 }, pageSize: 10, more: 3 } as const;
const SLUG = /^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$/;
const CATEGORY_SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;
const PAGE = /^[1-9][0-9]{0,5}$/;

const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", vary: "host" } as const;
/** A post varies by the reader's language too: its base sends to its translations. */
const POST_VARY = "host, accept-language";

/** A live version never changes: the last 200 read are kept by id. */
const versions = new Map<string, PostDocument>();
async function versionDocument(db: Db, id: string): Promise<PostDocument | null> {
  const known = versions.get(id);
  if (known) {
    versions.delete(id);
    versions.set(id, known);
    return known;
  }
  const [row] = await db.select({ document: blogPostVersions.document }).from(blogPostVersions).where(eq(blogPostVersions.id, id)).limit(1);
  if (!row) return null;
  versions.set(id, row.document);
  if (versions.size > 200) versions.delete(versions.keys().next().value!);
  return row.document;
}

/** Read at most every ten seconds. */
let site: { at: number; value: BlogSite | null } | null = null;
export function forgetServedBlog(): void {
  site = null;
}
async function blogNow(db: Db): Promise<BlogSite | null> {
  if (site && Date.now() - site.at < 10_000) return site.value;
  const row = await getBlog(db);
  site = { at: Date.now(), value: row ? await blogSiteFor(db, row) : null };
  return site.value;
}

function respond(method: string, status: number, body: string | null, headers: Record<string, string>): Response {
  return new Response(method === "HEAD" ? null : body, { status, headers });
}

function listContext(s: BlogSite, address: string): PostContext {
  return {
    name: s.blog.name,
    company: s.site.company,
    companyAccent: s.site.companyAccent,
    baseUrl: s.site.baseUrl,
    address,
    pageId: "",
    forms: {},
    pampasOrigin: s.site.pampasOrigin,
    blog: { name: s.blog.name, description: s.blog.description, look: s.blog.look, address: s.view.address, categories: s.categories },
  };
}

async function notice(db: Db, req: Request, method: string, s: BlogSite | null, words: { title: string; body: string }, status: number): Promise<Response> {
  if (!s) return noticeResponse(req, words, status);
  const { html } = renderBlogNotice(listContext(s, new URL(req.url).toString()), words);
  return respond(method, status, html, { ...HTML, "x-robots-tag": "noindex, nofollow", ...(status === 429 ? { "retry-after": "60" } : {}) });
}

type Place = { at: "here"; host: string | null; domainId: string | null } | { at: "moved"; to: string };

function placeOf(s: BlogSite, domain: { id: string; host: string } | null): Place | null {
  const current = s.view.domain;
  if (domain) {
    if (current && domain.id === current.id) return { at: "here", host: domain.host, domainId: domain.id };
    if (s.blog.previousDomainIds.includes(domain.id)) return { at: "moved", to: s.view.address };
    return null;
  }
  return current ? { at: "moved", to: s.view.address } : { at: "here", host: null, domainId: null };
}

/** With the reader's query. */
function movedTo(to: string, path: readonly string[], search: string): string | null {
  const [first, second] = path;
  if (path.length === 1 && first === "home") return `${blogIndexAddress(to)}${search}`;
  if (path.length === 1 && first === "feed.xml") return `${to}feed.xml${search}`;
  if (path.length === 2 && first === "p" && SLUG.test(second!)) return `${to}${second}${search}`;
  if (path.length === 2 && first === "category" && CATEGORY_SLUG.test(second!)) return `${categoryAddress(to, second!)}${search}`;
  return null;
}

/** A live post's row by its address, with its live version's document, or null. */
async function livePost(db: Db, slug: string) {
  const [row] = await db
    .select()
    .from(blogPosts)
    .where(and(eq(blogPosts.slug, slug), isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)))
    .limit(1);
  if (!row) return null;
  const doc = await versionDocument(db, row.liveVersionId!);
  return doc ? { post: row, doc } : null;
}

/** A quote whose customer withdrew (or is gone) is left out, from that moment. */
async function shown(db: Db, doc: PostDocument): Promise<PostDocument> {
  const page = await shownDocument(db, { version: 1, blocks: doc.blocks, settings: {} } as unknown as PageDocument);
  return { ...doc, blocks: page.blocks as PostDocument["blocks"] };
}

async function pictureFacts(db: Db, srcs: readonly string[]): Promise<{ sizes: Record<string, { width: number; height: number }>; smalls: Record<string, string> }> {
  const names = [...new Set(srcs.filter((s) => OWN_IMAGE.test(s)).map((s) => s.slice("/api/public/images/".length)))];
  if (!names.length) return { sizes: {}, smalls: {} };
  const rows = await db.select({ name: images.name, width: images.width, height: images.height, small: images.smallName }).from(images).where(inArray(images.name, names));
  return {
    sizes: Object.fromEntries(rows.map((r) => [imagePath(r.name), { width: r.width, height: r.height }])),
    smalls: Object.fromEntries(rows.filter((r) => r.small).map((r) => [imagePath(r.name), imagePath(r.small!)])),
  };
}

const LIVE = and(isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId));
const inCategory = (id: string): SQL => sql`${id} = ANY(${blogPosts.liveCategoryIds})`;

async function cards(db: Db, s: BlogSite, where: SQL | undefined, limit: number, offset = 0): Promise<PostCard[]> {
  const rows = await db
    .select({ id: blogPosts.id, slug: blogPosts.slug, first: blogPosts.firstPublishedAt, at: blogPosts.publishedAt, head: sql<PostDocument["head"]>`${blogPostVersions.document}->'head'` })
    .from(blogPosts)
    .innerJoin(blogPostVersions, eq(blogPostVersions.id, blogPosts.liveVersionId))
    .where(and(LIVE, where))
    .orderBy(desc(blogPosts.firstPublishedAt), desc(blogPosts.id))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({
    id: r.id,
    address: `${s.view.address}${r.slug}`,
    headline: r.head?.headline ?? "",
    standfirst: r.head?.standfirst ?? "",
    cover: { src: r.head?.cover?.src ?? "", alt: r.head?.cover?.alt ?? "" },
    categoryIds: r.head?.categoryIds ?? [],
    first: r.first ?? r.at ?? new Date(0),
  }));
}

async function liveCount(db: Db, where: SQL | undefined): Promise<number> {
  const [row] = await db.select({ n: count() }).from(blogPosts).where(and(LIVE, where));
  return Number(row?.n ?? 0);
}

const signedIn = (req: Request): boolean => (req.headers.get("cookie") ?? "").split(";").some((c) => c.trim().startsWith(`${SESSION_COOKIE}=`));

interface Answering {
  db: Db;
  req: Request;
  method: string;
  ip: string | null;
  s: BlogSite;
  place: Extract<Place, { at: "here" }>;
  later?: (task: () => Promise<void>) => void;
}

/** After the answer has gone. */
function counted(a: Answering, target: string, res: Response): Response {
  const ownHosts = [new URL(env().BASE_URL).host, ...(a.place.host ? [a.place.host] : []), visitorHost(a.req) ?? ""].filter(Boolean);
  const signedInHere = a.place.host === null && signedIn(a.req);
  countAfter(async () => {
    await countBlogView(a.db, { target, req: a.req, ip: a.ip, signedInHere, ownHosts });
    if (a.place.domainId) await markServed(a.db, a.place.domainId);
  }, a.later ?? ((task) => void task()));
  return res;
}

async function postAnswer(a: Answering, slug: string): Promise<Response> {
  const live = await livePost(a.db, slug);
  if (!live) return notice(a.db, a.req, a.method, a.s, BLOG_READER_WORDS.gone, 404);
  const { post } = live;
  // Only a person opening a base is sent to a translation, once; a translation's address, and a program, never are.
  const languages = await liveLanguagesOfPost(a.db, post, a.s.view.address);
  if (languages.length > 1 && post.translationOf === null && !readsAsProgram(a.req.headers.get("user-agent"))) {
    // The language the reader chose on the page wins over their browser's.
    const asked = askedLanguage(new URL(a.req.url).searchParams, a.req.headers.get("accept-language"), languages.filter((l) => !l.current).map((l) => l.code), post.language);
    const to = asked !== post.language ? languages.find((l) => l.code === asked) : undefined;
    // With the query the reader came with: a campaign's tags and a sign-up's answer go where they go.
    if (to) return new Response(null, { status: 302, headers: { location: sentOn(to.href, new URL(a.req.url).searchParams), "cache-control": "no-store", vary: POST_VARY } });
  }
  const doc = await shown(a.db, live.doc);
  const made = await postContextFor(a.db, a.s, post, doc, { first: post.firstPublishedAt ?? post.publishedAt, updated: post.publishedAt });
  const lang = made.blog.look.language.split("-")[0] === post.language ? made.blog.look.language : post.language;
  const ctx = { ...made, languages, blog: { ...made.blog, look: { ...made.blog.look, language: lang } } };
  const section = postSection(doc, a.s.categories);
  const more = section ? await cards(a.db, a.s, and(inCategory(section.id), ne(blogPosts.id, post.id)), BLOG_SERVE_LIMITS.more) : [];
  const pictures = await pictureFacts(a.db, more.map((c) => c.cover.src));
  const now = Date.now();
  const stamps = Object.fromEntries(Object.keys(ctx.guides ?? {}).map((id) => [id, { started: startStamp(id, now), honeypot: honeypotName(id) }]));
  const query = new URL(a.req.url).searchParams;
  const askedGuide = query.get("guide");
  const guide = (GUIDE_STATES as readonly string[]).includes(askedGuide ?? "") ? askedGuide : null;
  // A post carries revenue's tracking inline as a page does (`lib/pages/serve.ts`), on a host that remembers.
  const { inlineTrackingFor } = await import("@/lib/revenue/module");
  const tracking = await inlineTrackingFor(a.place.host ?? new URL(env().BASE_URL).hostname, null, a.db);
  const { html } = renderPost(
    doc,
    { ...ctx, postId: post.id, stamps, captcha: captchaPublic(), guide, more, images: { ...pictures.sizes, ...ctx.images }, smalls: pictures.smalls, query: query.toString(), tracking },
    { endFormId: a.s.blog.endFormId, endGuideId: a.s.blog.endGuideId },
  );
  const listed = doc.settings.index && a.s.blog.look.index;
  return counted(a, post.id, respond(a.method, 200, html, { ...HTML, vary: POST_VARY, ...(listed ? {} : { "x-robots-tag": "noindex, nofollow" }) }));
}

function pageOf(req: Request): number | null {
  const raw = new URL(req.url).searchParams.get("page");
  if (raw === null) return 1;
  return PAGE.test(raw) ? Number(raw) : null;
}

async function listAnswer(a: Answering, kind: { target: string; where: SQL | undefined; address: string; draw: (list: { cards: PostCard[]; page: number; pages: number }, ctx: PostContext) => { html: string } }): Promise<Response> {
  const page = pageOf(a.req);
  const total = await liveCount(a.db, kind.where);
  const pages = Math.ceil(total / BLOG_SERVE_LIMITS.pageSize);
  if (page === null || total === 0 || page > pages) return notice(a.db, a.req, a.method, a.s, BLOG_READER_WORDS.gone, 404);
  const list = await cards(a.db, a.s, kind.where, BLOG_SERVE_LIMITS.pageSize, (page - 1) * BLOG_SERVE_LIMITS.pageSize);
  const pictures = await pictureFacts(a.db, list.map((c) => c.cover.src));
  // As a post does: a handle on an email's link to them is spent and leaves the address.
  const { inlineTrackingFor } = await import("@/lib/revenue/module");
  const tracking = await inlineTrackingFor(a.place.host ?? new URL(env().BASE_URL).hostname, null, a.db);
  const ctx = { ...listContext(a.s, listPageAddress(kind.address, page)), images: pictures.sizes, smalls: pictures.smalls, tracking };
  const { html } = kind.draw({ cards: list, page, pages }, ctx);
  return counted(a, kind.target, respond(a.method, 200, html, { ...HTML, ...(a.s.blog.look.index ? {} : { "x-robots-tag": "noindex, nofollow" }) }));
}

async function categoryAnswer(a: Answering, slug: string): Promise<Response> {
  const [category] = await a.db.select().from(blogCategories).where(and(eq(blogCategories.slug, slug), isNull(blogCategories.archivedAt))).limit(1);
  if (!category) return notice(a.db, a.req, a.method, a.s, BLOG_READER_WORDS.gone, 404);
  return listAnswer(a, { target: category.id, where: inCategory(category.id), address: categoryAddress(a.s.view.address, category.slug), draw: (list, ctx) => renderCategory(category, list, ctx) });
}

async function feedResponse(a: Answering): Promise<Response> {
  if (!rateLimitInfo("growth-blog-feed", a.ip ?? "unknown", BLOG_SERVE_LIMITS.feed).ok) return notice(a.db, a.req, a.method, a.s, TOO_MANY, 429);
  const rows = await a.db
    .select({ id: blogPosts.id, slug: blogPosts.slug, version: blogPosts.liveVersionId, first: blogPosts.firstPublishedAt, at: blogPosts.publishedAt, categories: blogPosts.liveCategoryIds })
    .from(blogPosts)
    .where(LIVE)
    .orderBy(desc(blogPosts.firstPublishedAt), desc(blogPosts.id))
    .limit(FEED_SIZE);
  const names = new Map(a.s.categories.filter((c) => !c.archived).map((c) => [c.id, c.name]));
  const items: FeedItem[] = [];
  for (const r of rows) {
    const doc = await versionDocument(a.db, r.version!);
    if (!doc) continue;
    const first = r.first ?? r.at ?? new Date(0);
    items.push({ id: r.id, address: `${a.s.view.address}${r.slug}`, doc: await shown(a.db, doc), first, updated: r.at ?? first, categories: r.categories.flatMap((id) => (names.has(id) ? [names.get(id)!] : [])) });
  }
  const formIds = [...new Set(items.flatMap((i) => postFormIds(i.doc, a.s.blog.endFormId)))];
  const forms = Object.fromEntries((await formViews(a.db, formIds)).map((f) => [f.id, { title: f.title }]));
  const guideIds = [...new Set(items.flatMap((i) => postGuideIds(i.doc, a.s.blog)))];
  const guides = Object.fromEntries(Object.values(await guideViews(a.db, guideIds)).map((g) => [g.id, { title: g.title }]));
  const ctx = {
    blog: { name: a.s.blog.name, description: a.s.blog.description, language: a.s.blog.look.language, address: a.s.view.address, feed: a.s.blog.look.feed, updatedAt: a.s.blog.updatedAt },
    forms,
    endFormId: a.s.blog.endFormId,
    guides,
    endGuideId: a.s.blog.endGuideId,
    leftAt: (await a.db.select({ at: sql<Date | null>`max(${blogPosts.unpublishedAt})`.mapWith((v: unknown) => (v ? new Date(String(v)) : null)) }).from(blogPosts))[0]?.at ?? null,
  };
  const answer = feedAnswer(renderFeed(items, ctx), feedModified(items, ctx), a.req);
  return new Response(answer.body, { status: answer.status, headers: answer.headers });
}

function robots(method: string, host: string): Response {
  const body = ["User-agent: *", "Allow: /", "Disallow: /go/", "Disallow: /d/", `Sitemap: https://${host}/sitemap.xml`, ""].join("\n");
  return respond(method, 200, body, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
}

async function sitemap(db: Db, method: string, host: string): Promise<Response> {
  const urls = await blogSitemapUrls(db, { host });
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n${urlsetOpen(urls)}${urls.map(sitemapUrl).join("")}</urlset>\n`;
  return respond(method, 200, body, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" });
}

export async function serveBlog(req: Request, path: readonly string[], opts: { later?: (task: () => Promise<void>) => void } = {}): Promise<Response> {
  const db = getDb();
  const method = req.method === "HEAD" ? "HEAD" : "GET";
  const ip = clientIp(req) ?? null;
  const read = req.method === "GET" || req.method === "HEAD";
  if (!rateLimitInfo("growth-site-serve", ip ?? "unknown", SITE_LIMITS.serve).ok) return notice(db, req, method, await blogNow(db), TOO_MANY, 429);
  const s = await blogNow(db);
  if (!s) return notice(db, req, method, null, BLOG_READER_WORDS.gone, 404);
  const host = mayBePageDomain(visitorHost(req));
  const domain = host ? await domainForHost(host, db) : null;
  const place = placeOf(s, domain);
  if (!place || !read) return notice(db, req, method, s, BLOG_READER_WORDS.gone, 404);
  if (place.at === "moved") {
    const to = movedTo(place.to, path, new URL(req.url).search);
    if (!to) return notice(db, req, method, s, BLOG_READER_WORDS.gone, 404);
    return new Response(null, { status: 301, headers: { location: to, "cache-control": "no-store", vary: "host" } });
  }
  const a: Answering = { db, req, method, ip, s, place, later: opts.later };
  const [first, second] = path;
  if (path.length === 1 && first === "home") return listAnswer(a, { target: "index", where: undefined, address: blogIndexAddress(s.view.address), draw: renderIndex });
  if (path.length === 1 && first === "feed.xml") return feedResponse(a);
  if (path.length === 1 && place.host && first === "robots.txt") return robots(method, place.host);
  if (path.length === 1 && place.host && first === "sitemap.xml") return sitemap(db, method, place.host);
  if (path.length === 2 && first === "p" && SLUG.test(second!)) return postAnswer(a, second!);
  if (path.length === 2 && first === "category" && CATEGORY_SLUG.test(second!)) return categoryAnswer(a, second!);
  return notice(db, req, method, s, BLOG_READER_WORDS.gone, 404);
}
