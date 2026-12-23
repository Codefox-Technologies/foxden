import type { NextRequest, NextResponse } from "next/server";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
import { VISITOR_HOST_HEADER, visitorHostValue } from "./visitor-host";

/**
 * A request on a company's own web address, answered first by the proxy, before anything else runs, `/api/` included.
 * Null: the request is Growth's own. Only the paths listed here are answered on such a host; every other path and
 * method, sign-in, the app's pages and every other API route included, gets the not-found card, and so does any name
 * of three labels or more with no port that is not Growth's own: nothing of Growth is served under a name that is not
 * its own. Growth's own host and the hosts it is reached under inside the box are never looked up.
 * HSTS is for that host alone: the suite's own `includeSubDomains; preload` would pin the company's other subdomains
 * to https, and could put its domain on the browsers' preload list.
 */

const SLUG = /^\/([a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?)$/;
const FORM_SHOW = /^\/api\/public\/forms\/[a-z0-9]{6,20}\/show$/;
const GO = /^\/go\/([a-z0-9][a-z0-9-]{1,38}[a-z0-9])$/;
const ROOT_CODE = /^\/([a-z0-9][a-z0-9-]{1,38}[a-z0-9])$/;
const PICTURE = /^\/api\/public\/(images\/[0-9a-f]{32}\.(png|jpg|gif)|logo)$/;
const COLLECT = /^\/w\/sit_[A-Za-z0-9]{16}$/;
const GUIDE_POST = /^\/api\/public\/guides\/[a-z0-9]{6,20}$/;
const DOWNLOAD = /^\/d\/[A-Za-z0-9._~-]{20,400}$/;
const OWN = new Set(["/robots.txt", "/sitemap.xml", "/favicon.ico"]);
const POST_SLUG = /^\/([a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?)$/;
const CATEGORY = /^\/category\/([a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?)$/;
const HSTS = securityHeaderMap({ hsts: "this-host" })["Strict-Transport-Security"]!;

export async function pageDomainRequest(req: NextRequest): Promise<NextResponse | null> {
  const raw = req.headers.get("host");
  // The cheap test first, so Growth's own requests never import or read anything here.
  if (!raw || raw.includes(":") || raw.split(".").length < 3) return null;
  const { domainForHost, mayBePageDomain } = await import("./domains");
  const host = mayBePageDomain(raw);
  if (!host) return null;
  const { NextResponse } = await import("next/server");
  const answer = (res: NextResponse): NextResponse => {
    res.headers.set("Strict-Transport-Security", HSTS);
    return res;
  };
  // Every rewrite names the address in the gate's own sealed header: Next hands the route the server's Host
  // (`./visitor-host.ts`).
  const handOn = (url: URL) => {
    const headers = new Headers(req.headers);
    headers.set(VISITOR_HOST_HEADER, visitorHostValue(host));
    return answer(NextResponse.rewrite(url, { request: { headers } }));
  };
  const to = (inner: string) => handOn(new URL(`/api/public/site/${inner}${req.nextUrl.search}`, req.nextUrl));
  const domain = await domainForHost(host);
  if (!domain) return to("gone");
  const path = req.nextUrl.pathname;
  // A short link: only whether it was scanned goes on (a QR code carries `qr=1`); the rest of the query is never read.
  const toLink = (code: string) => handOn(new URL(`/api/public/go/${code}${req.nextUrl.searchParams.has("qr") ? "?qr=1" : ""}`, req.nextUrl));
  if (req.method === "POST") {
    const posted = GO.exec(path) ?? (domain.serves === "links" ? ROOT_CODE.exec(path) : null);
    if (posted) return toLink(posted[1]!);
  }
  if (domain.serves === "links") {
    if (req.method === "GET" || req.method === "HEAD") {
      if (path === "/") return domain.frontDoorCode ? toLink(domain.frontDoorCode) : to("gone");
      const code = GO.exec(path) ?? ROOT_CODE.exec(path);
      if (code) return toLink(code[1]!);
      if (PICTURE.test(path)) return answer(NextResponse.next());
      if (path === "/robots.txt" || path === "/favicon.ico") return to(path.slice(1));
    }
    return to("gone");
  }
  if (req.method === "GET" && FORM_SHOW.test(path)) return answer(NextResponse.next());
  if ((req.method === "POST" || req.method === "OPTIONS") && COLLECT.test(path)) return answer(NextResponse.next());
  if (req.method === "POST" && GUIDE_POST.test(path)) return answer(NextResponse.next());
  if ((req.method === "GET" || req.method === "HEAD" || req.method === "POST") && DOWNLOAD.test(path)) return answer(NextResponse.next());
  const read = req.method === "GET" || req.method === "HEAD";
  if (read) {
    const go = GO.exec(path);
    if (go) return toLink(go[1]!);
    if (PICTURE.test(path)) return answer(NextResponse.next());
  }
  const blog = domain.serves === "blog" ? "here" : (await (await import("@/lib/blog/moved")).blogLeftDomain(domain.id)) ? "left" : null;
  if (blog) {
    const toBlog = (inner: string) => handOn(new URL(`/api/public/blog/${inner}${req.nextUrl.search}`, req.nextUrl));
    if (read) {
      if (path === "/") return toBlog("home");
      if (path === "/feed.xml") return toBlog("feed.xml");
      if (path === "/favicon.ico" || (blog === "left" && OWN.has(path))) return to(path.slice(1));
      if (path === "/robots.txt" || path === "/sitemap.xml") return toBlog(path.slice(1));
      const category = CATEGORY.exec(path);
      if (category) return toBlog(`category/${category[1]}`);
      const slug = POST_SLUG.exec(path);
      if (slug) return toBlog(`p/${slug[1]}`);
    }
    return blog === "here" ? toBlog("gone") : to("gone");
  }
  if (read) {
    if (path === "/") return to("home");
    if (OWN.has(path)) return to(path.slice(1));
    const slug = SLUG.exec(path);
    if (slug) return to(`p/${slug[1]}`);
  }
  return to("gone");
}
