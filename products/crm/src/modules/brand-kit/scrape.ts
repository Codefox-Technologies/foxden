import { env } from "@/config/env";
import { hostIsSafe, ssrfSafeAgent } from "@/common/outbound";
import { TookTooLong, within } from "@/common/time-limit";
import { isPlaceholderPage, markCandidates, resolveMark } from "./mark";
import type { BrandKit, BrandKitScrape } from "./types";

/**
 * The website URL is typed by a person but fetched server-side, so every request must run on the SSRF-safe
 * agent with byte, time and count budgets. Only scrapeBrandKit does I/O.
 */

const HTML_MAX = 1_500_000; // bytes of homepage HTML we read
const CSS_MAX = 512_000; // per stylesheet
const CSS_FILES_MAX = 3;
const LOGO_INLINE_MAX = 150_000; // inline data: copy cap
const MARK_MAX = 1_000_000; // per candidate image, before it is decoded and shrunk
const FETCH_TIMEOUT_MS = 10_000;
/** Each reading of a page or its styles; a real one takes a small part of this. */
const READ_MS = 2_000;

const att = (tag: string, name: string): string | undefined => {
  const m =
    tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i")) ||
    tag.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i"));
  return m?.[1]?.trim() || undefined;
};

/** Regex is enough here: only attribute-bearing void tags are read, not a DOM. */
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
            // decodeURIComponent throws URIError on a malformed %-escape, which an attacker controls here: skip the
            // token, since scrapeBrandKit must never throw.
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
// Not HEX_RE: a global regex's .test() advances lastIndex, so a boolean test with it drops a valid match
// every other call.
const HEX_ONE_RE = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/i;

const normHex = (h: string): string => {
  const x = h.toLowerCase();
  return x.length === 4 ? `#${x[1]}${x[1]}${x[2]}${x[2]}${x[3]}${x[3]}` : x;
};

/** Real on the page but useless as the brand colour. */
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
 * Custom properties named like a brand token (`--…primary…`, `--…brand…`, `--…accent…`) outrank frequency
 * for the primary. The palette is plain frequency, most-used first.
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
  // A declared primary wins only when it is an actual colour: many sites define --primary as near-black ink.
  const accent = palette.find((h) => !isNeutral(h));
  const pick = (h: string | undefined) => (h && !isNeutral(normHex(h)) ? normHex(h) : undefined);
  const primary =
    pick(declaredPrimary && HEX_ONE_RE.test(declaredPrimary) ? declaredPrimary : undefined) ??
    pick(tokenPrimary) ??
    accent;
  return { palette, primary, fonts: fonts.slice(0, 4) };
}

/** "https://www.acme.com/x" becomes "acme.com". */
export function domainOfUrl(url: string): string | undefined {
  try {
    const u = new URL(url.includes("://") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, "").toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Following redirects is the normal path: websites are stored bare, and most apex domains redirect to www.
 * Three hops bounds a loop.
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
    // Redirects are followed by hand so every hop is checked. With `redirect: "follow"` a 302 to
    // http://169.254.169.254/ would be fetched: Node skips the dispatcher's custom `lookup` when the host is
    // an IP literal. `hostIsSafe` rejects a private IP literal and resolves anything else.
    for (let hop = 0; ; hop++) {
      const u = new URL(target);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { ok: false };
      if (options.allowUrl && !(await options.allowUrl(u.href))) return { ok: false };
      if (!(await hostIsSafe(u.hostname))) return { ok: false };
      res = await fetch(target, {
        // Connects to a validated public IP with no rebind window, and caps a body at 32MB. The tighter per-call
        // budget (maxBytes) is enforced below.
        dispatcher: ssrfSafeAgent,
        // The "+url" is who a site owner contacts about this crawler: this deployment.
        headers: { accept, "user-agent": `FennecBrandKit/1.0 (+${env().APP_ORIGIN})` },
        redirect: "manual",
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS),
      } as RequestInit);
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      if (hop >= MAX_REDIRECTS) return { ok: false };
      // Relative Locations are legal: resolve against the hop we made, not the original url.
      target = new URL(location, target).toString();
    }
    if (!res.ok) return { ok: false, status: res.status };
    // Reject on the declared size first, so a huge response is never buffered to the 32MB cap.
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

/** At most 12 requests, each SSRF-safe and capped in size and time. Never throws. */
export async function scrapeBrandKit(website: string): Promise<BrandKitScrape> {
  try {
    return await readSite(website);
  } catch (error) {
    if (error instanceof TookTooLong) return { ok: false, reason: "error", detail: "the page takes too long to read" };
    throw error;
  }
}

async function readSite(website: string): Promise<BrandKitScrape> {
  const sourceUrl = website.includes("://") ? website : `https://${website}`;
  const domain = domainOfUrl(sourceUrl);
  if (!domain) return { ok: false, reason: "error", detail: "bad website url" };
  if (!(await hostIsSafe(new URL(sourceUrl).hostname))) return { ok: false, reason: "unsafe_host" };

  const page = await safeGet(sourceUrl, "text/html", HTML_MAX);
  // `status` set means the site answered (a 403 to robots is common), so it exists.
  if (!page.ok) return { ok: false, reason: "unreachable", ...(page.status ? { status: page.status } : {}) };
  const html = textOf(page.body);
  const head = within(READ_MS, () => parseHead(html));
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

  // First-party stylesheets only: a CDN framework sheet describes the framework's palette, not the brand's.
  const cssTexts: string[] = [];
  for (const href of head.stylesheets) {
    if (cssTexts.length >= CSS_FILES_MAX) break;
    const url = abs(base, href);
    if (!url || !firstParty(url)) continue;
    const css = await safeGet(url, "text/css", CSS_MAX);
    if (css.ok) cssTexts.push(textOf(css.body));
  }
  for (const m of within(READ_MS, () => html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) ?? []) {
    cssTexts.push(m.slice(0, CSS_MAX));
  }

  const css = within(READ_MS, () => parseCss(cssTexts, head.themeColor ?? manifestTheme));

  const candidates = within(READ_MS, () => markCandidates(html, base, manifestUrl && manifestJson ? { url: manifestUrl, json: manifestJson } : undefined));
  // The header's logo image, not the first <img> that says "logo", which is often a customer's.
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

  const mark = within(READ_MS, () => isPlaceholderPage(html)) ? null : await resolveMark(candidates, (url) => safeGet(url, "image/*", MARK_MAX));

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
