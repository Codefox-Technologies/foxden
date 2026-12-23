import type { NextRequest, NextResponse } from "next/server";

/**
 * Every address Growth answers outside its signed-in pages, declared once; `proxy.ts` and `next.config.ts` both
 * read this list, so a new surface is one entry here.
 * - `kind`: `reader` (opened from an email), `hosted` (shared by the company, such as a form), `image`, `site`
 * (the company's own web page), `redirect`, `machine` (called by a program), `signed-in` (an API route that
 * answers only a session).
 * - `headers`: `reader` (the baseline with no referrer and never indexed), `baseline` (the suite's), `image` (the
 * baseline and a sandbox that runs nothing), `own` (the entry sets its own; next.config leaves the address out of
 * the baseline).
 * - `source`: Next's path pattern, matched by the proxy too.
 * - `rewrite`: run by the proxy first; an answer to send instead, or null to go on.
 * next.config reads this file at build time, so it imports nothing at run time: `rewrite` and `own` import what
 * they need when they run, and are handed `NextResponse` by the proxy.
 */
export type PublicKind = "reader" | "hosted" | "image" | "site" | "redirect" | "machine" | "signed-in";
export type HeaderProfile = "reader" | "baseline" | "image" | "own";

type Next = typeof NextResponse;

export interface PublicPath {
  source: string;
  kind: PublicKind;
  headers: HeaderProfile;
  rewrite?(params: Record<string, string>, req: NextRequest, next: Next): NextResponse | null | Promise<NextResponse | null>;
  own?(params: Record<string, string>, req: NextRequest): Record<string, string> | Promise<Record<string, string>>;
  /**
   * An address held for an area still being built: no route answers it yet, and the step that adds its route takes the
   * mark off.
   */
  coming?: string;
}

/**
 * A reader's address whose token has a broken escape (`%E0%A4%A` cut short): the framework answers it with a server
 * error, even behind a rewrite, so the reader is sent on to the same page with a token that reads as a link that does
 * not work.
 */
const brokenTo = (prefix: string) => (params: Record<string, string>, req: NextRequest, next: Next): NextResponse | null => {
  try {
    decodeURIComponent(params.token!);
    return null;
  } catch {
    return next.redirect(new URL(`/${prefix}/not-a-token`, req.nextUrl), 303);
  }
};

export const PUBLIC_PATHS: readonly PublicPath[] = [
  // The reader's way out, from a campaign's footer and List-Unsubscribe: a mail app's one-click POST goes to the route.
  {
    source: "/u/:token",
    kind: "reader",
    headers: "reader",
    rewrite: (params, req, next) => brokenTo("u")(params, req, next) ?? (req.method === "POST" && /^[A-Za-z0-9._-]{1,300}$/.test(params.token!) ? next.rewrite(new URL(`/api/public/unsubscribe/${params.token}`, req.nextUrl)) : null),
  },
  { source: "/p/:token", kind: "reader", headers: "reader", rewrite: brokenTo("p") },
  // A tracked click: a token whose signature holds goes to the route that sends the reader on; any other is the page
  // that says the link is no longer available, and never a redirect.
  {
    source: "/c/:token",
    kind: "redirect",
    headers: "reader",
    rewrite: async (params, req, next) => {
      const broken = brokenTo("c")(params, req, next);
      if (broken || (req.method !== "GET" && req.method !== "HEAD")) return broken;
      const { readClickToken } = await import("@/lib/tracking/tokens");
      return readClickToken(params.token!) ? next.rewrite(new URL(`/api/public/click/${params.token}`, req.nextUrl)) : null;
    },
  },
  { source: "/o/:token", kind: "image", headers: "reader", rewrite: brokenTo("o") },
  { source: "/confirm/:token", kind: "reader", headers: "reader", rewrite: brokenTo("confirm") },
  { source: "/s/:key", kind: "redirect", headers: "baseline" },
  { source: "/api/public/:kind(unsubscribe|resubscribe|preferences|click)/:token", kind: "reader", headers: "reader" },
  { source: "/api/public/:kind(confirm|forms)/:token", kind: "reader", headers: "reader" },
  { source: "/api/public/images/:name", kind: "image", headers: "image" },
  { source: "/api/hooks/email", kind: "machine", headers: "baseline" },
  { source: "/api/health", kind: "machine", headers: "baseline" },
  { source: "/manifest.webmanifest", kind: "machine", headers: "baseline" },
  { source: "/opengraph-image", kind: "image", headers: "baseline" },
  { source: "/api/public/company-card", kind: "image", headers: "baseline" },
  { source: "/icons/:file", kind: "image", headers: "baseline" },
  { source: "/favicon.ico", kind: "image", headers: "baseline" },
  // Signed-in API routes: each answers only a session (or Admin's signed call), listed so a route is never missed.
  { source: "/api/bug-report", kind: "signed-in", headers: "baseline" },
  { source: "/api/campaigns/:id/export", kind: "signed-in", headers: "baseline" },
  { source: "/api/contacts/export", kind: "signed-in", headers: "baseline" },
  { source: "/api/images", kind: "signed-in", headers: "baseline" },
  { source: "/api/imports", kind: "signed-in", headers: "baseline" },
  { source: "/api/imports/:id/problems", kind: "signed-in", headers: "baseline" },
  { source: "/api/journeys/:id/live", kind: "signed-in", headers: "baseline" },
  { source: "/api/notifications", kind: "signed-in", headers: "baseline" },
  { source: "/api/settings/updates", kind: "signed-in", headers: "baseline" },
  { source: "/api/suite-links", kind: "signed-in", headers: "baseline" },

  // The visitor's own query is kept. A broken escape is a page that is not there.
  {
    source: "/l/:slug*",
    kind: "site",
    headers: "baseline",
    rewrite: (params, req, next) => {
      let slug = params.slug ?? "";
      try {
        decodeURIComponent(slug);
      } catch {
        slug = "-";
      }
      return next.rewrite(new URL(`/api/public/site/l/${slug}${req.nextUrl.search}`, req.nextUrl));
    },
  },
  { source: "/robots.txt", kind: "site", headers: "baseline", rewrite: (_params, req, next) => next.rewrite(new URL("/api/public/site/robots.txt", req.nextUrl)) },
  { source: "/sitemap.xml", kind: "site", headers: "baseline", rewrite: (_params, req, next) => next.rewrite(new URL("/api/public/site/sitemap.xml", req.nextUrl)) },
  { source: "/api/public/site/:path*", kind: "site", headers: "baseline" },
  // A short link, `/go/<code>`: handed to the route that sends people on to its stored place. A broken escape is a code
  // that is not there.
  {
    source: "/go/:code",
    kind: "redirect",
    headers: "baseline",
    rewrite: (params, req, next) => {
      let code = params.code ?? "";
      try {
        decodeURIComponent(code);
      } catch {
        code = "-";
      }
      // Only whether it was scanned goes on (a QR code carries `qr=1`): the rest of the query is never read.
      return next.rewrite(new URL(`/api/public/go/${code}${req.nextUrl.searchParams.has("qr") ? "?qr=1" : ""}`, req.nextUrl));
    },
  },
  { source: "/api/public/go/:code", kind: "redirect", headers: "baseline" },
  { source: "/api/public/logo", kind: "site", headers: "baseline" },
  // The box's front door asking whether a host is an address of the company's own before it fetches a certificate.
  { source: "/api/public/page-domains/ask/:key", kind: "machine", headers: "baseline" },
  { source: "/api/links/:id/qr", kind: "signed-in", headers: "baseline" },
  { source: "/api/forms/:id/qr", kind: "signed-in", headers: "baseline" },
  // The one door that shows a sign-up form: a 303 to its form on Pampas, or to the page below (lib/forms/show.ts).
  { source: "/api/public/forms/:key/show", kind: "redirect", headers: "baseline" },
  // Framable on any site (it holds nothing), never indexed.
  {
    source: "/sign-ups/:state",
    kind: "hosted",
    headers: "own",
    own: async () => ({ ...(await import("@codefox/shared/http/security-headers.mjs")).securityHeaderMap({ framing: "leave" }), "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" }),
  },

  // Signed by Foxden Admin.
  { source: "/api/suite/events", kind: "machine", headers: "baseline" },

  // Started by a person's form (signed in, same origin).
  { source: "/api/social/connect/:network", kind: "signed-in", headers: "baseline" },
  { source: "/api/social/callback/:network", kind: "signed-in", headers: "reader" },
  // Signed in, a sandbox that runs nothing.
  { source: "/api/social/cards/:name", kind: "signed-in", headers: "image" },
  // For Meta's servers to fetch, 48 hours: a sandbox that runs nothing.
  { source: "/api/public/social-images/:name", kind: "image", headers: "image" },
  // The upload is signed in and same origin, each part capped; the bytes are a sandbox that runs nothing.
  { source: "/api/social/videos/uploads", kind: "signed-in", headers: "baseline" },
  { source: "/api/social/videos/uploads/:id", kind: "signed-in", headers: "baseline" },
  { source: "/api/social/videos/uploads/:id/parts/:n", kind: "signed-in", headers: "baseline" },
  { source: "/api/social/videos/:id/file", kind: "signed-in", headers: "image" },
  // Signed in, the bytes a sandbox that runs nothing.
  { source: "/api/social/documents", kind: "signed-in", headers: "baseline" },
  { source: "/api/social/documents/:id/file", kind: "signed-in", headers: "image" },
  // A token rides in each.
  { source: "/post-preview/:token", kind: "reader", headers: "reader", rewrite: brokenTo("post-preview") },
  { source: "/api/public/post-share/:token", kind: "reader", headers: "reader" },
  { source: "/api/public/post-share/:token/:kind/:name", kind: "image", headers: "image" },

  // Opening it records nothing.
  { source: "/f/:token", kind: "reader", headers: "reader", rewrite: brokenTo("f") },
  // Opening it records nothing.
  { source: "/t/:token", kind: "reader", headers: "reader", rewrite: brokenTo("t") },
  { source: "/api/public/:kind(answers|testimonials|referrals|invites)/:token", kind: "reader", headers: "reader" },
  // The email went to the referrer, never the link they share. Opening it records nothing.
  { source: "/i/:token", kind: "reader", headers: "reader", rewrite: brokenTo("i") },
  // A referrer's link: one this server signed goes to the route that sends the visitor on to the form (303); any
  // other is the page that says it does not work, or the preview.
  {
    source: "/r/:token",
    kind: "redirect",
    headers: "reader",
    rewrite: async (params, req, next) => {
      const broken = brokenTo("r")(params, req, next);
      if (broken || (req.method !== "GET" && req.method !== "HEAD")) return broken;
      const { readReferralToken } = await import("@/lib/feedback/tokens");
      return readReferralToken(params.token!) ? next.rewrite(new URL(`/api/public/referrals/${params.token}`, req.nextUrl)) : null;
    },
  },
  // Answered CORS to the site's origins by their routes.
  { source: "/q/:key", kind: "reader", headers: "reader" },
  { source: "/api/public/surveys/:key", kind: "site", headers: "baseline" },
  { source: "/api/public/surveys/:key/page", kind: "redirect", headers: "reader" },
  { source: "/api/public/sites/:key/known", kind: "site", headers: "baseline" },

  // Its signature is checked before its limit, by its route.
  { source: "/api/listening/in/:provider", kind: "machine", headers: "baseline" },

  // Revenue's script and its collector are under `/w/`, below: one door it shares with the blog's loader.

  // `/b/` itself never arrives: Next sends it to `/b` first. A broken escape is a post that is not there.
  { source: "/b", kind: "site", headers: "baseline", rewrite: (_params, req, next) => next.rewrite(new URL(`/api/public/blog/home${req.nextUrl.search}`, req.nextUrl)) },
  {
    source: "/b/:path*",
    kind: "site",
    headers: "baseline",
    rewrite: (params, req, next) => {
      const raw = params.path ?? "";
      let parts: string[];
      try {
        decodeURIComponent(raw);
        parts = raw.split("/");
      } catch {
        parts = [];
      }
      const inner = parts.length === 1 && parts[0] === "feed.xml" ? "feed.xml" : parts.length === 2 && parts[0] === "category" ? `category/${parts[1]}` : parts.length === 1 && parts[0] ? `p/${parts[0]}` : "gone";
      return next.rewrite(new URL(`/api/public/blog/${inner}${req.nextUrl.search}`, req.nextUrl));
    },
  },
  { source: "/api/public/blog/:path*", kind: "site", headers: "baseline" },
  // One guide request's download page (GET) and its file (POST), on the request's own host: a token rides in it. Its
  // headers are its own: a reader's (no referrer, never indexed) with no framing policy, since the route sends one for
  // each answer (the page is never framed; the file is a sandbox that runs nothing), and a rule here would replace it.
  {
    source: "/d/:token",
    kind: "reader",
    headers: "own",
    rewrite: brokenTo("d"),
    own: async () => ({ ...(await import("@codefox/shared/http/security-headers.mjs")).securityHeaderMap({ referrer: "no-referrer", framing: "leave" }), "X-Robots-Tag": "noindex, nofollow" }),
  },
  { source: "/api/public/guides/:key", kind: "hosted", headers: "baseline" },
  // Answered CORS to its origins.
  { source: "/api/public/sites/:key", kind: "machine", headers: "baseline" },
  { source: "/api/public/sites/:key/seen", kind: "machine", headers: "baseline" },
  { source: "/api/guides/:id/file", kind: "signed-in", headers: "baseline" },

  // Started by a person's form (signed in, same origin).
  { source: "/api/ads/connect/:platform", kind: "signed-in", headers: "baseline" },
  { source: "/api/ads/callback/:platform", kind: "signed-in", headers: "reader" },

  // Their own headers (`lib/emails/archive-headers.ts`).
  { source: "/e/:slug", kind: "site", headers: "own", own: async (params, req) => (await import("@/lib/emails/archive-headers")).archivePathHeaders(params, "index", req) },
  { source: "/e/:slug/feed.xml", kind: "site", headers: "own", own: async (params, req) => (await import("@/lib/emails/archive-headers")).archivePathHeaders(params, "feed", req) },
  { source: "/e/:slug/:entry", kind: "site", headers: "own", own: async (params, req) => (await import("@/lib/emails/archive-headers")).archivePathHeaders(params, "entry", req) },
  // A token rides in it, and a reader's copy is an email's own HTML under a content policy that runs nothing. Its
  // headers are its own so the policy is not the baseline's.
  {
    source: "/v/:token",
    kind: "reader",
    headers: "own",
    rewrite: brokenTo("v"),
    own: async (params) => (await import("@/lib/campaigns/web-copy-headers")).webCopyHeaders(params.token ?? ""),
  },
  // A page that is not there wears the baseline, and a `/v/` one the reader profile; the entries above match first.
  { source: "/e/:rest*", kind: "site", headers: "own", own: async () => (await import("@/lib/emails/archive-headers")).archiveHeaders("feed", false) },
  { source: "/v/:rest*", kind: "reader", headers: "own", own: async () => (await import("@/lib/campaigns/web-copy-headers")).webCopyHeaders("gone") },

  // A broken escape is a link that is not there.
  {
    source: "/book/:token",
    kind: "redirect",
    headers: "reader",
    rewrite: (params, req, next) => {
      let token = params.token ?? "";
      try {
        decodeURIComponent(token);
      } catch {
        token = "-";
      }
      return next.rewrite(new URL(`/api/public/book/${token}`, req.nextUrl));
    },
  },
  { source: "/api/public/book/:token", kind: "redirect", headers: "reader" },

  // Each checked by its own route before it is read.
  { source: "/api/hooks/email/:service", kind: "machine", headers: "baseline" },
  // delivery: end

  // A token rides in each. A share's headers are its own: never kept by a cache, framed only by the company's own sites
  // when the share allows it.
  {
    source: "/share/:token",
    kind: "reader",
    headers: "own",
    rewrite: async (params, req, next) => brokenTo("share")(params, req, next) ?? (await import("@/lib/results-share/door")).shareDoor(params.token ?? "", req, next),
    own: async (params, req) => (await import("@/lib/results-share/door")).shareHeaders(params.token ?? "", req),
  },
  { source: "/share/:token/password", kind: "reader", headers: "own", own: async () => (await import("@/lib/results-share/door")).shareHeaderMap() },
  { source: "/share/:token/gone", kind: "reader", headers: "own", own: async () => (await import("@/lib/results-share/door")).shareHeaderMap() },
  {
    source: "/r/stop/:token",
    kind: "reader",
    headers: "reader",
    rewrite: (params, req, next) =>
      brokenTo("r/stop")(params, req, next) ?? (req.method === "POST" && /^[A-Za-z0-9_-]{1,64}$/.test(params.token ?? "") ? next.rewrite(new URL(`/r/stop/${params.token}/post`, req.nextUrl)) : null),
  },
  { source: "/r/stop/:token/post", kind: "reader", headers: "reader" },

  // A token rides in each, and a mail app's one-click POST goes to the route, as `/u/`'s.
  {
    source: "/stop/:token",
    kind: "reader",
    headers: "reader",
    rewrite: (params, req, next) => brokenTo("stop")(params, req, next) ?? (req.method === "POST" && /^[A-Za-z0-9._-]{1,300}$/.test(params.token!) ? next.rewrite(new URL(`/api/public/outreach-stop/${params.token}`, req.nextUrl)) : null),
  },
  { source: "/ask/:token", kind: "reader", headers: "reader", rewrite: (params, req, next) => brokenTo("ask")(params, req, next) ?? (req.method === "POST" && /^[A-Za-z0-9._-]{1,300}$/.test(params.token!) ? next.rewrite(new URL(`/api/public/outreach-ask/${params.token}`, req.nextUrl)) : null) },
  { source: "/api/public/:kind(outreach-stop|outreach-ask)/:token", kind: "reader", headers: "reader" },
  // Only where a sequence counts them.
  { source: "/oo/:token", kind: "image", headers: "reader", rewrite: brokenTo("oo") },
  // A good click token goes to the route that sends the reader on; any other is the page that says the link is no longer
  // available (`/c/`'s rule).
  {
    source: "/oc/:token",
    kind: "redirect",
    headers: "reader",
    rewrite: async (params, req, next) => {
      const broken = brokenTo("oc")(params, req, next);
      if (broken || (req.method !== "GET" && req.method !== "HEAD")) return broken;
      const { readOutreachClickToken } = await import("@/lib/outbound/tracking");
      return readOutreachClickToken(params.token!) ? next.rewrite(new URL(`/api/public/outreach-click/${params.token}`, req.nextUrl)) : null;
    },
  },
  { source: "/api/public/outreach-click/:token", kind: "redirect", headers: "reader" },
  // Each checked by its own route.
  { source: "/api/integrations/fennec/:door", kind: "machine", headers: "baseline" },
  { source: "/api/integrations/cape/:door", kind: "machine", headers: "baseline" },
  { source: "/api/integrations/culpeo/:door", kind: "machine", headers: "baseline" },
  // Started by a person's form (signed in, same origin).
  { source: "/api/outbound/connect/:provider", kind: "signed-in", headers: "baseline" },
  // Token-free, for the person who started it.
  { source: "/api/outbound/connect/:provider/callback", kind: "signed-in", headers: "reader" },

  // For the person signed in.
  { source: "/api/reports/:id/export", kind: "signed-in", headers: "baseline" },
  // A token rides in it, never kept by a cache. A reader's headers: no referrer, never indexed.
  { source: "/r/csv/:token", kind: "reader", headers: "reader", rewrite: brokenTo("r/csv") },

  // The one script a company puts on its own website, one door for two areas: the blog's loader and pinned modules, and
  // revenue's collector (`lib/public/w.ts`). Each sets every header of its own answer (CORS, caching, nosniff).
  { source: "/w/:rest*", kind: "site", headers: "own" },
];

/** Next's path pattern as a regular expression over a pathname, with each `:name` as a named group. */
export function patternOf(source: string): RegExp {
  const body = source
    .split("/")
    .map((part) => {
      const m = /^:([a-z]+)(\(([^)]+)\))?(\*)?$/i.exec(part);
      if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (m[4]) return `(?<${m[1]}>.*)`;
      return `(?<${m[1]}>${m[3] ?? "[^/]+"})`;
    })
    .join("/");
  return new RegExp(`^${body}$`);
}

const COMPILED = PUBLIC_PATHS.map((entry) => ({ entry, pattern: patternOf(entry.source) }));

/** The entry an address belongs to, and its named parts, or null. */
export function publicPathOf(pathname: string): { entry: PublicPath; params: Record<string, string> } | null {
  for (const { entry, pattern } of COMPILED) {
    const m = pattern.exec(pathname);
    if (m) return { entry, params: { ...(m.groups ?? {}) } };
  }
  return null;
}
