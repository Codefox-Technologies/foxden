import { env } from "@/config/env";
import { hostIsSafe, ssrfSafeAgent } from "@/common/outbound";
import { isPlaceholderPage, markCandidates, resolveMark } from "./mark";
import type { BrandKit, BrandKitScrape } from "./types";

/**
 * Brand-kit scraper — fetch the company homepage and read its visual identity
 * out of plain HTML + CSS. No headless browser (nothing heavy in the app
 * container): head tags, the web-app manifest, and first-party stylesheets
 * carry everything the co-branding flow needs. The website URL is
 * operator-entered but still fetched server-side, so every request runs on the
 * SSRF-safe agent with hard byte/time/count budgets.
 *
 * Pure parsers are exported for tests; only scrapeBrandKit does I/O.
 */

const HTML_MAX = 1_500_000; // bytes of homepage HTML we read
const CSS_MAX = 512_000; // per stylesheet
const CSS_FILES_MAX = 3;
const LOGO_INLINE_MAX = 150_000; // inline data: copy cap
const MARK_MAX = 1_000_000; // per candidate image, before it is decoded and shrunk
const FETCH_TIMEOUT_MS = 10_000;

const att = (tag: string, name: string): string | undefined => {
  const m =
    tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i")) ||
    tag.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i"));
  return m?.[1]?.trim() || undefined;
};

/** All tags of a kind, as raw strings ("<link …>"). Regex is fine here: we only
 * read attribute-bearing void tags out of the <head>, not a DOM. */
const tags = (html: string, tag: string): string[] =>
  html.match(new RegExp(`<${tag}\\b[^>]*>`, "gi")) ?? [];

function metaContent(html: string, key: string): string | undefined {
  for (const t of tags(html, "meta")) {
    const name = (att(t, "name") ?? att(t, "property") ?? "").toLowerCase();
    if (name === key.toLowerCase()) return att(t, "content");
  }
  return undefined;
}

interface HeadRefs {
  favicon?: string;
  appleIcon?: string;
  ogImage?: string;
  manifest?: string;
  stylesheets: string[];
  themeColor?: string;
  siteName?: string;
  description?: string;
  googleFontFamilies: string[];
}

/** Read every brand-relevant reference out of the homepage HTML (URLs still relative). */
export function parseHead(html: string): HeadRefs {
  const out: HeadRefs = { stylesheets: [], googleFontFamilies: [] };
  for (const t of tags(html, "link")) {
    const rel = (att(t, "rel") ?? "").toLowerCase();
    const href = att(t, "href");
    if (!href) continue;
    if (/(^|\s)icon(\s|$)|shortcut icon/.test(rel) && !out.favicon) out.favicon = href;
    if (rel.includes("apple-touch-icon") && !out.appleIcon) out.appleIcon = href;
    if (rel === "manifest" && !out.manifest) out.manifest = href;
    if (rel === "stylesheet") {
      out.stylesheets.push(href);
      if (/fonts\.googleapis\.com\/css/i.test(href)) {
        // css2 repeats `family=` per font; the v1 API separates with `|`.
        for (const m of href.matchAll(/[?&]family=([^&"']+)/gi)) {
          for (const fam of m[1]!.split("|")) {
            // decodeURIComponent throws URIError on a malformed %-escape in the
            // attacker-controlled href — skip that token rather than let the throw
            // escape parseHead and break scrapeBrandKit's never-throws contract.
            let name: string;
            try {
              name = decodeURIComponent(fam.split(":")[0]!).replace(/\+/g, " ").trim();
            } catch {
              continue;
            }
            if (name && !out.googleFontFamilies.includes(name)) out.googleFontFamilies.push(name);
          }
        }
      }
    }
  }
  out.ogImage = metaContent(html, "og:image");
  out.themeColor = metaContent(html, "theme-color");
  out.siteName = metaContent(html, "og:site_name");
  out.description = metaContent(html, "og:description") ?? metaContent(html, "description");
  return out;
}

const HEX_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
// Non-global twin for one-off validity checks: a global regex's .test() advances
// lastIndex, and HEX_RE is module-level, so reusing it for a boolean test drops a
// valid match every other call (and across scrapes).
const HEX_ONE_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/i;

const normHex = (h: string): string => {
  const x = h.toLowerCase();
  return x.length === 4 ? `#${x[1]}${x[1]}${x[2]}${x[2]}${x[3]}${x[3]}` : x;
};

/** Near-white/near-black/greys — real on the page but useless as "the brand color". */
export function isNeutral(hex: string): boolean {
  const h = normHex(hex);
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min < 24 || max > 245 || max < 20;
}

interface CssBrand {
  palette: string[];
  primary?: string;
  fonts: string[];
}

/**
 * Palette + fonts from stylesheet text. Custom properties named like a brand
 * token (`--…primary…`, `--…brand…`, `--…accent…`) outrank raw frequency for
 * the primary pick; the palette itself is plain frequency, most-used first.
 */
export function parseCss(cssTexts: string[], declaredPrimary?: string): CssBrand {
  const freq = new Map<string, number>();
  let tokenPrimary: string | undefined;
  const fonts: string[] = [];
  for (const css of cssTexts) {
    for (const m of css.match(HEX_RE) ?? []) {
      const h = normHex(m);
      freq.set(h, (freq.get(h) ?? 0) + 1);
    }
    if (!tokenPrimary) {
      const tok = css.match(
        /--[\w-]*(?:primary|brand|accent)[\w-]*\s*:\s*(#(?:[0-9a-f]{6}|[0-9a-f]{3})\b)/i,
      );
      if (tok?.[1]) tokenPrimary = normHex(tok[1]);
    }
    for (const fm of css.match(/font-family\s*:\s*([^;}{]+)/gi) ?? []) {
      const fam = fm
        .replace(/font-family\s*:\s*/i, "")
        .split(",")[0]!
        .replace(/["']/g, "")
        .replace(/\s*!important/i, "")
        .trim();
      if (
        fam &&
        fam.length < 40 &&
        !/^(inherit|initial|unset|var\(|sans-serif|serif|monospace|system-ui|-apple-system|ui-)/i.test(fam) &&
        !fonts.some((f) => f.toLowerCase() === fam.toLowerCase())
      ) {
        fonts.push(fam);
      }
    }
  }
  const palette = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([h]) => h)
    .slice(0, 8);
  // A declared/tokened primary wins ONLY when it's an actual color — shadcn-era
  // sites define --primary as near-black ink, which is useless for co-branding.
  const accent = palette.find((h) => !isNeutral(h));
  const pick = (h: string | undefined) => (h && !isNeutral(normHex(h)) ? normHex(h) : undefined);
  const primary =
    pick(declaredPrimary && HEX_ONE_RE.test(declaredPrimary) ? declaredPrimary : undefined) ??
    pick(tokenPrimary) ??
    accent;
  return { palette, primary, fonts: fonts.slice(0, 4) };
}

/** Bare registrable host: "https://www.acme.com/x" → "acme.com". */
export function domainOfUrl(url: string): string | undefined {
  try {
    const u = new URL(url.includes("://") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, "").toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Apex domains redirect. `codefox.ai` 307s to `www.codefox.ai`; `hubspot.com`
 * 301s to `www.hubspot.com`. `companies.website` is stored bare and only gets an
 * `https://` prefix, so following redirects is the normal path, not the edge
 * case — refusing every 3xx would return an empty brand kit for most real sites.
 * Three hops is more than any of them need and short enough to bound a loop.
 */
const MAX_REDIRECTS = 3;

export async function safeGet(
  url: string,
  accept: string,
  maxBytes: number,
  options: { signal?: AbortSignal; allowUrl?: (url: string) => boolean | Promise<boolean> } = {},
): Promise<{ ok: true; body: ArrayBuffer; contentType: string; url: string; robots: string } | { ok: false; status?: number }> {
  try {
    let target = url;
    let res: Response | undefined;
    // Redirects are followed BY HAND so every hop is checked. `redirect:
    // "follow"` let undici chase a `Location` nothing had validated, and the
    // hardened dispatcher is not a backstop for that: Node skips a custom
    // `lookup` when the host is already an IP literal, so a 302 to
    // http://169.254.169.254/ was fetched. (A redirect to a *hostname* that
    // resolves privately was still caught by the agent.) `hostIsSafe` covers
    // both — it rejects a private IP literal outright and resolves anything
    // else — so re-running it per hop is the whole fix.
    for (let hop = 0; ; hop++) {
      const u = new URL(target);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { ok: false };
      if (options.allowUrl && !(await options.allowUrl(u.href))) return { ok: false };
      if (!(await hostIsSafe(u.hostname))) return { ok: false };
      res = await fetch(target, {
        // Same hardened dispatcher as the call pipeline: resolves + connects to a
        // validated public IP (no rebind window), with a 32MB hard body cap as a
        // backstop. The tighter per-call budget (maxBytes) is enforced below.
        dispatcher: ssrfSafeAgent,
        // The "+url" is who a site owner contacts about this crawler: this
        // deployment, where it used to be crm.codefox.ai from every instance.
        headers: { accept, "user-agent": `FennecBrandKit/1.0 (+${env().APP_ORIGIN})` },
        redirect: "manual",
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS),
      } as RequestInit);
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      if (hop >= MAX_REDIRECTS) return { ok: false };
      // Relative Locations are legal and common; resolve against the hop we
      // actually made, not the original url.
      target = new URL(location, target).toString();
    }
    if (!res.ok) return { ok: false, status: res.status };
    // Reject on the declared size before materializing the body, so a server that
    // announces a huge response never gets buffered to the 32MB dispatcher cap.
    const declaredLen = Number(res.headers.get("content-length"));
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) return { ok: false };
    const body = await res.arrayBuffer();
    if (body.byteLength > maxBytes) return { ok: false };
    return { ok: true, body, contentType: res.headers.get("content-type") ?? "", url: target, robots: res.headers.get("x-robots-tag") ?? "" };
  } catch {
    return { ok: false };
  }
}

const textOf = (buf: ArrayBuffer): string => new TextDecoder("utf-8", { fatal: false }).decode(buf);

const abs = (base: string, href: string | undefined): string | undefined => {
  if (!href) return undefined;
  try {
    const u = new URL(href, base);
    return /^https?:$/.test(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Scrape one website into a BrandKit. Budget: 1 HTML + ≤3 first-party CSS +
 * manifest + 1 logo inline copy + ≤6 mark candidates: ≤12 requests, each
 * SSRF-safe and size/time capped. Never throws.
 */
export async function scrapeBrandKit(website: string): Promise<BrandKitScrape> {
  const sourceUrl = website.includes("://") ? website : `https://${website}`;
  const domain = domainOfUrl(sourceUrl);
  if (!domain) return { ok: false, reason: "error", detail: "bad website url" };
  if (!(await hostIsSafe(new URL(sourceUrl).hostname))) return { ok: false, reason: "unsafe_host" };

  const page = await safeGet(sourceUrl, "text/html", HTML_MAX);
  // `status` set means the site answered (a 403 to robots is common): it exists.
  if (!page.ok) return { ok: false, reason: "unreachable", ...(page.status ? { status: page.status } : {}) };
  const html = textOf(page.body);
  const head = parseHead(html);
  // Relative references resolve against the page actually served: an apex that
  // redirects to www or to /en/ moves the base, not just the host.
  const base = page.url;
  const firstParty = (url: string) => [domain, domainOfUrl(base)].includes(domainOfUrl(url));

  // Manifest: theme/background colors + big icons (best favicon substitute).
  let manifestTheme: string | undefined;
  let manifestBg: string | undefined;
  let manifestIcon: string | undefined;
  let manifestJson: unknown;
  const manifestUrl = abs(base, head.manifest);
  if (manifestUrl && firstParty(manifestUrl)) {
    const mf = await safeGet(manifestUrl, "application/json", 100_000);
    if (mf.ok) {
      try {
        const j = JSON.parse(textOf(mf.body)) as {
          theme_color?: string;
          background_color?: string;
          icons?: Array<{ src?: string; sizes?: string }>;
        };
        manifestJson = j;
        manifestTheme = j.theme_color;
        manifestBg = j.background_color;
        const icon = (j.icons ?? [])
          .filter((i) => i.src)
          .sort((a, b) => parseInt(b.sizes ?? "0", 10) - parseInt(a.sizes ?? "0", 10))[0];
        manifestIcon = abs(manifestUrl, icon?.src);
      } catch {
        /* not json — skip */
      }
    }
  }

  // First-party stylesheets only — a CDN framework sheet describes the
  // framework's palette, not the brand's.
  const cssTexts: string[] = [];
  for (const href of head.stylesheets) {
    if (cssTexts.length >= CSS_FILES_MAX) break;
    const url = abs(base, href);
    if (!url || !firstParty(url)) continue;
    const css = await safeGet(url, "text/css", CSS_MAX);
    if (css.ok) cssTexts.push(textOf(css.body));
  }
  // Inline <style> blocks count too (Tailwind-era sites often inline tokens).
  for (const m of html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/gi) ?? []) {
    cssTexts.push(m.slice(0, CSS_MAX));
  }

  const css = parseCss(cssTexts, head.themeColor ?? manifestTheme);

  const candidates = markCandidates(html, base, manifestUrl && manifestJson ? { url: manifestUrl, json: manifestJson } : undefined);
  // The header's logo image, not the first <img> that says "logo": that was as
  // often a customer's, from the wall of them further down the page.
  const logoUrl =
    candidates.find((c) => c.source === "logo-img")?.url ?? abs(base, head.appleIcon) ?? manifestIcon ?? abs(base, head.ogImage);
  const faviconUrl = abs(base, head.favicon) ?? abs(base, "/favicon.ico");

  // Small inline copy so the kit survives the client's site being down.
  let logoData: string | undefined;
  if (logoUrl) {
    const img = await safeGet(logoUrl, "image/*", LOGO_INLINE_MAX);
    if (img.ok && /^image\//i.test(img.contentType)) {
      logoData = `data:${img.contentType.split(";")[0]};base64,${Buffer.from(img.body).toString("base64")}`;
    }
  }

  // The square mark the CRM shows beside the company's name. A hosting default
  // or parked page has no mark of the company's to give.
  const mark = isPlaceholderPage(html) ? null : await resolveMark(candidates, (url) => safeGet(url, "image/*", MARK_MAX));

  const kit: BrandKit = {
    sourceUrl,
    domain,
    logo: {
      url: logoUrl,
      data: logoData,
      faviconUrl,
      ogImageUrl: abs(base, head.ogImage),
      mark: mark?.data ?? null,
      ...(mark ? { markUrl: mark.url } : {}),
    },
    colors: {
      primary: css.primary,
      background: manifestBg?.toLowerCase(),
      palette: css.palette,
    },
    fonts: [...new Set([...head.googleFontFamilies, ...css.fonts])].slice(0, 4),
    siteName: head.siteName,
    description: head.description?.slice(0, 500),
    scrapedAt: new Date().toISOString(),
  };
  return { ok: true, kit };
}
