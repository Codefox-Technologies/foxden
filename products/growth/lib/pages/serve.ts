import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { blog, blogPosts, pages, pageTests, pageTestVariants, pageVersions, siteVisitors } from "@/lib/db/schema";
import type { TrackedSiteRow } from "@/lib/revenue/sites";
import { blogSitemapUrls } from "@/lib/blog/sitemap";
import { captchaPublic } from "@/lib/forms/guards";
import { honeypotName, startStamp } from "@/lib/forms/tokens";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { pageContextFor, pageSite, type PageSite } from "./context";
import { domainForHost, markServed, mayBePageDomain } from "./domains";
import { visitorHost } from "./visitor-host";
import type { PageDocument } from "./document";
import { shownDocument } from "./quotes";
import { GUIDE_STATES, renderNotice, renderPage, type NoticeForm, type PageContext } from "./render";
import { liveLanguagesOf } from "./translations";
import { sitemapAlternates } from "@/lib/languages/alternates";
import { languagesNow } from "@/lib/languages/now";
import { askedLanguage, readsAsProgram, sentOn } from "@/lib/languages/pick";
import { countable, countAfter, countView, utcDay } from "./visits";
import { PAGE_GONE, TOO_MANY } from "./words";
import { assignVariant, type TestVariant } from "./assignment";
import { knownColumns, rememberedId, type KnownVisitor } from "./known";
import { hasPersonalised, personalised } from "./personalise";

/**
 * Only a live version is ever drawn: never a draft, never a version a tool asked for. No session is read (a session
 * cookie's presence only stops a member's own look being counted). `?signup=` only picks which of the page's own
 * answers to show. Anything else answers the not-found card, 404, never indexed.
 */

export const SITE_LIMITS = { serve: { max: 600, windowMs: 60_000 } } as const;
const SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;

/** Every page answer varies by its host and by the visitor's language. */
const HTML = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", vary: "host, accept-language" } as const;

/** A version never changes once made. What a visitor and a link card see is the version's alone. */
type Version = { document: PageDocument; name: string };
const versions = new Map<string, Version>();
async function versionOf(db: Db, id: string): Promise<Version | null> {
  const known = versions.get(id);
  if (known) {
    versions.delete(id);
    versions.set(id, known);
    return known;
  }
  const [row] = await db.select({ document: pageVersions.document, name: pageVersions.name }).from(pageVersions).where(eq(pageVersions.id, id)).limit(1);
  if (!row) return null;
  versions.set(id, row);
  if (versions.size > 200) versions.delete(versions.keys().next().value!);
  return row;
}

/**
 * A change made on this server (a start, a weight, an end) forgets it at once; a publish, which ends the test, moves
 * the live version, so it is read again on the next view.
 */
export type RunningTest = { id: string; variants: Array<TestVariant & { versionId: string }> };
const running = new Map<string, { at: number; test: RunningTest | null }>();
export function forgetServedTests(): void {
  running.clear();
}
async function runningTestOf(db: Db, pageId: string, liveVersionId: string | null): Promise<RunningTest | null> {
  const key = `${pageId}:${liveVersionId ?? ""}`;
  const held = running.get(key);
  if (held && Date.now() - held.at < 5_000) return held.test;
  const rows = await db
    .select({ testId: pageTests.id, id: pageTestVariants.id, letter: pageTestVariants.letter, weight: pageTestVariants.weight, versionId: pageTestVariants.versionId })
    .from(pageTests)
    .innerJoin(pageTestVariants, eq(pageTestVariants.testId, pageTests.id))
    .where(and(eq(pageTests.pageId, pageId), eq(pageTests.state, "running"), isNotNull(pageTestVariants.versionId)))
    .orderBy(pageTestVariants.letter);
  const test = rows.length >= 2 ? { id: rows[0]!.testId, variants: rows.map((r) => ({ id: r.id, letter: r.letter, weight: r.weight, versionId: r.versionId! })) } : null;
  running.set(key, { at: Date.now(), test });
  if (running.size > 500) running.delete(running.keys().next().value!);
  return test;
}

async function countVariantView(db: Db, testId: string, variantId: string, day: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO page_test_days (test_id, variant_id, day, views) VALUES (${testId}, ${variantId}, ${day}, 1)
    ON CONFLICT (variant_id, day) DO UPDATE SET views = page_test_days.views + 1`);
}

let site: { at: number; value: PageSite } | null = null;
export function forgetServedSite(): void {
  site = null;
}
async function siteNow(db: Db): Promise<PageSite> {
  if (site && Date.now() - site.at < 10_000) return site.value;
  site = { at: Date.now(), value: await pageSite(db) };
  return site.value;
}

function respond(method: string, status: number, body: string, headers: Record<string, string>): Response {
  return new Response(method === "HEAD" ? null : body, { status, headers });
}

async function notice(db: Db, req: Request, method: string, words: { title: string; body: string }, status: number, opts: { form?: NoticeForm; noCard?: boolean } = {}): Promise<Response> {
  const s = await siteNow(db);
  const { html } = renderNotice({ company: s.company, companyAccent: s.companyAccent, baseUrl: s.baseUrl, address: new URL(req.url).toString() }, words, opts);
  return respond(method, status, html, { ...HTML, "x-robots-tag": "noindex, nofollow", ...(status === 429 ? { "retry-after": "60" } : {}) });
}

/**
 * A short link's cards carry no link card (`noCard`): a chat app unfurling the address learns nothing of where it
 * goes.
 */
export async function noticeResponse(req: Request, words: { title: string; body: string }, status: number, opts: { form?: NoticeForm; noCard?: boolean } = {}): Promise<Response> {
  return notice(getDb(), req, req.method === "HEAD" ? "HEAD" : "GET", words, status, opts);
}

type Domain = { id: string; host: string };

/** On an address of the company's own, its home page when `slug` is null. */
async function livePage(db: Db, domain: Domain | null, slug: string | null, remembered: { site: TrackedSiteRow; id: string } | null = null) {
  const where = and(
    domain ? eq(pages.domainId, domain.id) : isNull(pages.domainId),
    slug === null ? eq(pages.isHome, true) : eq(pages.slug, slug),
    isNull(pages.archivedAt),
    isNotNull(pages.liveVersionId),
  );
  // A request naming a remembered visitor (`./known.ts`) has their row read in the same query, at most one row by its
  // key, so a personalised block or a test's split never waits on a read of its own.
  let row: { page: typeof pages.$inferSelect } | undefined;
  let known: KnownVisitor | null = null;
  if (remembered) {
    const [joined] = await db.select({ page: pages, ...knownColumns }).from(pages).leftJoin(siteVisitors, eq(siteVisitors.id, remembered.id)).where(where).limit(1);
    row = joined;
    if (joined?.visitor) known = { site: remembered.site, visitor: joined.visitor, objected: joined.objected };
  } else [row] = await db.select({ page: pages }).from(pages).where(where).limit(1);
  if (!row) return null;
  const version = await versionOf(db, row.page.liveVersionId!);
  // A rename since changes nothing a visitor sees until the next publish.
  return version ? { page: { ...row.page, name: version.name }, doc: version.document, known } : null;
}

async function pageResponse(
  db: Db,
  method: string,
  page: typeof pages.$inferSelect,
  domain: Domain | null,
  whole: PageDocument,
  query: URLSearchParams,
  variant: string | null = null,
  slots?: (doc: PageDocument) => Promise<PageDocument>,
  languages: PageContext["languages"] = [],
): Promise<Response> {
  const s = await siteNow(db);
  const [context, doc] = await Promise.all([pageContextFor(db, s, page, domain, whole), slots ? slots(whole) : whole]);
  const ctx = { ...context, languages };
  const now = Date.now();
  const stamps = Object.fromEntries(Object.keys(ctx.guides ?? {}).map((id) => [id, { started: startStamp(id, now), honeypot: honeypotName(id) }]));
  const askedGuide = query.get("guide");
  const guide = (GUIDE_STATES as readonly string[]).includes(askedGuide ?? "") ? askedGuide : null;
  // A quote whose customer withdrew is not drawn, from that moment: the version itself never changes. On a site that
  // remembers here, the page carries its tracking inline, named in its policy.
  const { inlineTrackingFor } = await import("@/lib/revenue/module");
  const tracking = await inlineTrackingFor(domain?.host ?? new URL(s.baseUrl).hostname, page.id, db);
  const { html } = renderPage(await shownDocument(db, doc), { ...ctx, stamps, captcha: captchaPublic(), variant, query: query.toString(), tracking, guide });
  return respond(method, 200, html, { ...HTML, ...(doc.settings.index ? {} : { "x-robots-tag": "noindex, nofollow" }) });
}

function domainRobots(method: string, domain: Domain): Response {
  const body = ["User-agent: *", "Allow: /", "Disallow: /go/", `Sitemap: https://${domain.host}/sitemap.xml`, ""].join("\n");
  return respond(method, 200, body, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
}

function linksRobots(method: string): Response {
  return respond(method, 200, ["User-agent: *", "Disallow: /", ""].join("\n"), { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
}

async function domainSitemap(db: Db, method: string, domain: Domain): Promise<Response> {
  const listed = await db
    .select({ id: pages.id, slug: pages.slug, home: pages.isHome, at: pages.publishedAt, language: pages.language, translationOf: pages.translationOf })
    .from(pages)
    .innerJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .where(and(eq(pages.domainId, domain.id), isNull(pages.archivedAt), sql`coalesce((${pageVersions.document}->'settings'->>'index')::boolean, true)`))
    .orderBy(desc(pages.isHome), desc(pages.publishedAt))
    .limit(5000);
  const located = listed.map((p) => ({ ...p, loc: `https://${domain.host}/${p.home ? "" : p.slug}` }));
  const alternates = sitemapAlternates(located, (await languagesNow(db)).on);
  const url = (loc: string, at: Date | null, alt = "") => `<url><loc>${xml(loc)}</loc>${at ? `<lastmod>${at.toISOString()}</lastmod>` : ""}${alt}</url>`;
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${alternates.size ? ` xmlns:xhtml="http://www.w3.org/1999/xhtml"` : ""}>${located.map((p) => url(p.loc, p.at, alternates.get(p.id))).join("")}</urlset>\n`;
  return respond(method, 200, body, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" });
}

/** `/b$` and `/b?`, never a bare `/b`, which would open `/blog`. */
async function robots(db: Db, method: string): Promise<Response> {
  const base = env().BASE_URL.replace(/\/+$/, "");
  const [blogLive] = await db.select({ id: blogPosts.id }).from(blogPosts).where(isNotNull(blogPosts.firstPublishedAt)).limit(1);
  // The public archive is always allowed, so an archive kept out of search engines has its `noindex` read: a page
  // blocked here is never read.
  const body = ["User-agent: *", "Allow: /l/", "Allow: /s/", "Allow: /e/", ...(blogLive ? ["Allow: /b$", "Allow: /b?", "Allow: /b/"] : []), "Allow: /api/public/images/", "Disallow: /", `Sitemap: ${base}/sitemap.xml`, ""].join("\n");
  return respond(method, 200, body, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** A sign-up form is no page of ours (`/s/<key>` leads to it on Pampas), so none is listed. */
async function sitemap(db: Db, method: string): Promise<Response> {
  const base = env().BASE_URL.replace(/\/+$/, "");
  const listed = await db
    .select({ id: pages.id, slug: pages.slug, at: pages.publishedAt, language: pages.language, translationOf: pages.translationOf })
    .from(pages)
    .innerJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .where(and(isNull(pages.domainId), isNull(pages.archivedAt), sql`coalesce((${pageVersions.document}->'settings'->>'index')::boolean, true)`))
    .orderBy(desc(pages.publishedAt))
    .limit(5000);
  const located = listed.map((p) => ({ ...p, loc: `${base}/l/${p.slug}` }));
  const alternates = sitemapAlternates(located, (await languagesNow(db)).on);
  const [b] = await db.select({ domainId: blog.domainId }).from(blog).limit(1);
  const posts = b && !b.domainId ? await blogSitemapUrls(db, { host: null }) : [];
  const { archiveSitemapEntries } = await import("@/lib/emails/archive-render");
  const archived = await archiveSitemapEntries(db, base);
  const url = (loc: string, at: Date | null, alt = "") => `<url><loc>${xml(loc)}</loc>${at ? `<lastmod>${at.toISOString()}</lastmod>` : ""}${alt}</url>`;
  const xhtml = alternates.size || posts.some((u) => u.alt) ? ` xmlns:xhtml="http://www.w3.org/1999/xhtml"` : "";
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>${[...located.map((p) => url(p.loc, p.at, alternates.get(p.id))), ...posts.map((u) => url(u.loc, u.lastmod, u.alt)), ...archived.map((e) => url(e.loc, e.lastmod))].join("")}</urlset>\n`;
  return respond(method, 200, body, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" });
}

const signedIn = (req: Request): boolean => (req.headers.get("cookie") ?? "").split(";").some((c) => c.trim().startsWith(`${SESSION_COOKIE}=`));

/** The per-address limit comes first, before anything is read. A view is counted after the answer has gone. */
export async function serveSite(req: Request, path: readonly string[], opts: { later?: (task: () => Promise<void>) => void } = {}): Promise<Response> {
  const db = getDb();
  const method = req.method === "HEAD" ? "HEAD" : "GET";
  const ip = clientIp(req) ?? null;
  if (!rateLimitInfo("growth-site-serve", ip ?? "unknown", SITE_LIMITS.serve).ok) return notice(db, req, method, TOO_MANY, 429);
  const host = mayBePageDomain(visitorHost(req));
  const domain = host ? await domainForHost(host, db) : null;
  const read = req.method === "GET" || req.method === "HEAD";
  if (domain?.serves === "links") {
    // An address for short links: its robots and its icon; never a page, whatever the proxy was handed.
    if (read && path.length === 1 && path[0] === "robots.txt") return linksRobots(method);
    if (read && path.length === 1 && path[0] === "favicon.ico") return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    return notice(db, req, method, PAGE_GONE, 404);
  }
  if (domain) {
    if (read && path.length === 1 && path[0] === "robots.txt") return domainRobots(method, domain);
    if (read && path.length === 1 && path[0] === "sitemap.xml") return domainSitemap(db, method, domain);
    if (read && path.length === 1 && path[0] === "favicon.ico") return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    const slug = path.length === 1 && path[0] === "home" ? null : path.length === 2 && path[0] === "p" && SLUG.test(path[1]!) ? path[1]! : undefined;
    if (read && slug !== undefined) {
      const live = await livePage(db, domain, slug, await rememberedId(db, req, domain.host));
      if (live) return served(db, req, method, ip, live, domain, opts.later, false);
    }
    return notice(db, req, method, PAGE_GONE, 404);
  }
  if (read && path.length === 1 && path[0] === "robots.txt") return robots(db, method);
  if (read && path.length === 1 && path[0] === "sitemap.xml") return sitemap(db, method);
  if (read && path.length === 2 && path[0] === "l" && SLUG.test(path[1]!)) {
    const live = await livePage(db, null, path[1]!, await rememberedId(db, req, new URL(env().BASE_URL).hostname));
    if (live) return served(db, req, method, ip, live, null, opts.later, signedIn(req));
  }
  return notice(db, req, method, PAGE_GONE, 404);
}

async function served(
  db: Db,
  req: Request,
  method: string,
  ip: string | null,
  live: { page: typeof pages.$inferSelect; doc: PageDocument; known: KnownVisitor | null },
  domain: Domain | null,
  later: ((task: () => Promise<void>) => void) | undefined,
  signedInHere: boolean,
): Promise<Response> {
  // A person opening a base whose browser asks for a live translation's language is sent there once: no cookie, nothing
  // kept, no chain (a translation's address is never sent on), and a program gets what it asked for. Before a running
  // test's split: a visitor sent to a translation is drawn that page, not a variant of this one.
  const languages = await liveLanguagesOf(db, live.page, (await siteNow(db)).baseUrl);
  if (languages.length > 1 && live.page.translationOf === null && !readsAsProgram(req.headers.get("user-agent"))) {
    const offered = languages.filter((l) => !l.current).map((l) => l.code);
    // The language the visitor chose on the page (its languages row's link to the base) wins over their browser's.
    const asked = askedLanguage(new URL(req.url).searchParams, req.headers.get("accept-language"), offered, live.page.language);
    const to = asked !== live.page.language ? languages.find((l) => l.code === asked) : undefined;
    // With the query the visitor came with: a campaign's tags and a sign-up's answer go where they go.
    if (to) return new Response(null, { status: 302, headers: { location: sentOn(to.href, new URL(req.url).searchParams), "cache-control": "no-store", vary: HTML.vary } });
  }
  // Stored nowhere. The page's own name and live version stay what they are.
  const now = new Date();
  const { known } = live;
  const test = await runningTestOf(db, live.page.id, live.page.liveVersionId);
  let shown: { page: typeof pages.$inferSelect; doc: PageDocument } = live;
  let variant: RunningTest["variants"][number] | null = null;
  if (test) {
    variant = assignVariant(test, { visitorId: known?.visitor.id ?? null, ip, userAgent: req.headers.get("user-agent") ?? "", day: utcDay(now), countable: countable(req, { signedInHere }) });
    const version = await versionOf(db, variant.versionId);
    if (version) shown = { page: { ...live.page, name: version.name }, doc: version.document };
    else variant = null;
  }
  // The other slot is never sent.
  const slots = hasPersonalised(shown.doc) ? (doc: PageDocument) => personalised(db, req, doc, known) : undefined;
  const res = await pageResponse(db, method, shown.page, domain, shown.doc, new URL(req.url).searchParams, variant?.id ?? null, slots, languages);
  const ownHosts = [new URL(env().BASE_URL).host, ...(domain ? [domain.host] : []), visitorHost(req) ?? ""].filter(Boolean);
  countAfter(async () => {
    const counted = await countView(db, { pageId: live.page.id, req, ip, signedInHere, ownHosts, now });
    if (counted && test && variant) await countVariantView(db, test.id, variant.id, utcDay(now));
    if (domain) await markServed(db, domain.id);
  }, later ?? ((task) => void task()));
  return res;
}
