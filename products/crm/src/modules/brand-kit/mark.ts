import { DomUtils, parseDocument } from "htmlparser2";
import { isTag, type Element } from "domhandler";
import sharp from "sharp";
import { logoPixels } from "./logo-pixels";

/**
 * A company's mark: the small square picture the CRM shows beside its name.
 *
 * Read from what the site itself declares for exactly this job (the
 * apple-touch-icon, its icons and web manifest, its structured-data logo),
 * fetched and decoded here rather than linked, so a mark never depends on the
 * company's site being up and a broken or generic image is caught before
 * anybody sees it. Initials beat a wrong logo, so every doubt is a refusal.
 *
 * Pure parsing and decoding; the caller supplies the fetch.
 */

type MarkSource = "apple-touch-icon" | "json-ld" | "manifest" | "icon" | "logo-img" | "mask-icon" | "favicon" | "og:image";

interface MarkCandidate {
  url: string;
  source: MarkSource;
  /** Largest declared side in pixels; 512 for a vector, 0 when unknown. */
  size: number;
}

interface Mark {
  /** data:image/webp;base64,… at most 160px on its longer side. */
  data: string;
  source: MarkSource;
  /** Where it was fetched from, after redirects. */
  url: string;
}

type Fetched = { ok: true; body: ArrayBuffer; contentType: string; url: string } | { ok: false };

// Images that ship with a host, a CMS or a starter template rather than with
// the company: WordPress's own W, Wix's and Squarespace's stand-ins, Webflow's
// default favicon and webclip, starter-kit art, parking pages.
const GENERIC = [
  /\/wp-includes\/images\/w-logo/i,
  /^https?:\/\/(?:www\.)?wix\.com\/favicon\.ico/i,
  /\/universal\/default-favicon/i,
  /(?:website-files\.com|cloudfront\.net)\/img\/(?:favicon|webclip)/i,
  /\/(?:vite|next|vercel|react|logo192|logo512)\.(?:svg|png)$/i,
  /(?:sedoparking|bodis|parkingcrew|above\.com|dan\.com|afternic|hugedomains)/i,
  /\/(?:placeholder|default)[-_]?(?:logo|icon|favicon|image)/i,
];

const isGenericImageUrl = (url: string) => GENERIC.some((re) => re.test(url));

// Hosting defaults and parked domains: whatever icon they carry is not the company's.
const PLACEHOLDER_TITLE =
  /^(?:index of\b|welcome to nginx|apache2? .*default page|it works!?$|default web site page|iis windows server|account suspended|this (?:domain|site) (?:is|may be) (?:for sale|parked)|domain (?:is )?for sale|parked (?:free|domain)|future home of|website coming soon|react app$|vite \+ react)/i;

export function isPlaceholderPage(html: string): boolean {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  return PLACEHOLDER_TITLE.test(title);
}

const absolute = (raw: unknown, base: string): string | null => {
  if (typeof raw !== "string" || !raw.trim() || /^data:/i.test(raw.trim())) return null;
  try {
    const url = new URL(raw.trim(), base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};

/** "180x180 32x32" → 180; "any" or an SVG → 512 (a vector draws at any size). */
function declared(sizes: string | undefined, type: string | undefined, url: string): number {
  if (/svg/i.test(type ?? "") || /\.svg(?:$|\?)/i.test(url) || /\bany\b/i.test(sizes ?? "")) return 512;
  return Math.max(0, ...(sizes ?? "").split(/\s+/).map((s) => parseInt(s, 10) || 0));
}

const RANK: Record<MarkSource, number> = {
  "apple-touch-icon": 0, "json-ld": 1, manifest: 2, icon: 3, "logo-img": 4, "mask-icon": 6, favicon: 7, "og:image": 8,
};
// A 16px or 32px favicon is still the company's, but every larger image goes first.
const rank = (c: MarkCandidate) => (c.source === "icon" && c.size < 64 ? 5 : RANK[c.source]);

/**
 * A "logo" image counts only in the page's header or navigation, or inside a
 * link to its home page: a wall of customers' logos further down is the one
 * place a page is guaranteed to carry other companies' marks.
 */
function inBanner(img: Element, base: string): boolean {
  const home = new URL(base);
  for (let p = img.parent; p && isTag(p); p = p.parent) {
    if (p.name === "header" || p.name === "nav") return true;
    if (p.name === "a" && p.attribs.href) {
      try {
        const to = new URL(p.attribs.href, base);
        const sameSite = to.hostname.replace(/^www\./, "") === home.hostname.replace(/^www\./, "");
        if (sameSite && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(to.pathname)) return true;
      } catch { /* not a link anywhere */ }
    }
  }
  return false;
}

const ORGANIZATION = /Organization|Corporation|Business|Company|Brand|Store|Agency|Firm|Office/;

/** Every image the page declares for its identity, best first. */
export function markCandidates(html: string, pageUrl: string, manifest?: { url: string; json: unknown }): MarkCandidate[] {
  const doc = parseDocument(html);
  const nodes = DomUtils.findAll(isTag, doc.children);
  const base = absolute(nodes.find((n) => n.name === "base")?.attribs.href, pageUrl) ?? pageUrl;
  const out: MarkCandidate[] = [];
  const add = (raw: unknown, source: MarkSource, size = 0) => {
    const url = absolute(raw, base);
    if (url && !out.some((c) => c.url === url)) out.push({ url, source, size });
  };
  let logoImages = 0;
  for (const n of nodes) {
    const a = n.attribs;
    if (n.name === "link") {
      const rel = ` ${(a.rel ?? "").toLowerCase()} `;
      const href = absolute(a.href, base);
      if (!href) continue;
      const size = declared(a.sizes, a.type, href);
      if (rel.includes(" apple-touch-icon")) add(href, "apple-touch-icon", size || 180);
      else if (rel.includes(" mask-icon ")) add(href, "mask-icon", 512);
      else if (rel.includes(" icon ")) add(href, "icon", size);
    } else if (n.name === "meta" && /^og:image(?::url)?$/i.test(a.property ?? a.name ?? "")) {
      add(a.content, "og:image");
    } else if (n.name === "script" && /ld\+json/i.test(a.type ?? "")) {
      const walk = (v: unknown, depth: number): void => {
        if (!v || typeof v !== "object" || depth > 8) return;
        if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
        const o = v as Record<string, unknown>;
        if ([o["@type"]].flat().some((t) => typeof t === "string" && ORGANIZATION.test(t))) {
          const logo = o.logo;
          add(typeof logo === "object" && logo ? (logo as Record<string, unknown>).url ?? (logo as Record<string, unknown>).contentUrl : logo, "json-ld");
        }
        Object.values(o).forEach((x) => walk(x, depth + 1));
      };
      try { walk(JSON.parse(DomUtils.textContent(n)), 0); } catch { /* Broken structured data is no evidence. */ }
    } else if (n.name === "img" && logoImages < 2 && inBanner(n, base)) {
      const src = a.src ?? a["data-src"];
      if (`${src ?? ""} ${a.alt ?? ""} ${a.class ?? ""} ${a.id ?? ""}`.toLowerCase().includes("logo")) {
        logoImages++;
        add(src, "logo-img");
      }
    }
  }
  const m = manifest?.json as { name?: unknown; short_name?: unknown; icons?: unknown } | undefined;
  // Create React App's untouched manifest carries the React logo.
  if (m && Array.isArray(m.icons) && !/^(?:react app|create react app sample)$/i.test(String(m.short_name ?? m.name ?? ""))) {
    for (const icon of m.icons as Array<Record<string, unknown>>) {
      if (/monochrome/i.test(String(icon.purpose ?? ""))) continue;
      const url = absolute(icon.src, manifest!.url);
      if (url) add(url, "manifest", declared(String(icon.sizes ?? ""), String(icon.type ?? ""), url));
    }
  }
  add(new URL("/favicon.ico", base).href, "favicon");
  return out
    .map((c, i) => ({ c, i }))
    .sort((x, y) => rank(x.c) - rank(y.c) || y.c.size - x.c.size || x.i - y.i)
    .map(({ c }) => c);
}

/** A Windows .ico: its largest PNG entry, or its largest 32- or 24-bit bitmap as RGBA. */
export function icoImage(buf: Buffer): Buffer | { raw: Buffer; width: number; height: number } | null {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return null;
  const count = buf.readUInt16LE(4);
  let best: { offset: number; bytes: number; side: number } | null = null;
  for (let i = 0; i < count && 6 + i * 16 + 16 <= buf.length; i++) {
    const e = 6 + i * 16;
    const side = buf[e] || 256;
    const bytes = buf.readUInt32LE(e + 8), offset = buf.readUInt32LE(e + 12);
    if (offset + bytes <= buf.length && (!best || side > best.side)) best = { offset, bytes, side };
  }
  if (!best) return null;
  const entry = buf.subarray(best.offset, best.offset + best.bytes);
  if (entry.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return entry;
  if (entry.length < 40) return null;
  const width = entry.readInt32LE(4), height = Math.abs(entry.readInt32LE(8)) / 2, bpp = entry.readUInt16LE(14);
  if ((bpp !== 32 && bpp !== 24) || width <= 0 || height <= 0 || width > 256 || height > 256) return null;
  const stride = Math.ceil((width * bpp) / 32) * 4;
  const maskStride = Math.ceil(width / 32) * 4;
  const pixels = entry.readUInt32LE(0);
  if (pixels + stride * height > entry.length) return null;
  const raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = pixels + (height - 1 - y) * stride; // bottom-up
    for (let x = 0; x < width; x++) {
      const p = row + x * (bpp / 8), o = (y * width + x) * 4;
      raw[o] = entry[p + 2]!; raw[o + 1] = entry[p + 1]!; raw[o + 2] = entry[p]!;
      if (bpp === 32) raw[o + 3] = entry[p + 3]!;
      else {
        const mask = pixels + stride * height + (height - 1 - y) * maskStride;
        raw[o + 3] = mask + maskStride <= entry.length && (entry[mask + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 0 : 255;
      }
    }
  }
  return { raw, width, height };
}

/**
 * Decode one fetched image into a mark, or null when it is not usable: not an
 * image, smaller than 24px, a banner or strip, blank or a single colour.
 * `square` says whether it fits a square tile as it is.
 */
export async function markImage(body: ArrayBuffer): Promise<{ data: string; square: boolean } | null> {
  try {
    let input: Buffer | { raw: Buffer; width: number; height: number } = Buffer.from(body);
    if (input.readUInt16LE(0) === 0 && input.readUInt16LE(2) === 1) input = icoImage(input) ?? Buffer.alloc(0);
    const open = (density?: number) =>
      Buffer.isBuffer(input)
        ? sharp(input, { density, animated: false, limitInputPixels: 100_000_000 })
        : sharp(input.raw, { raw: { width: input.width, height: input.height, channels: 4 } });
    const meta = await open().metadata();
    if (!meta.width || !meta.height) return null;
    const vector = meta.format === "svg";
    if (!vector && Math.min(meta.width, meta.height) < 24) return null;
    const ratio = meta.width / meta.height;
    if (ratio > 4 || ratio < 0.25) return null;
    // A vector is drawn large enough for the tile, however small its own viewBox.
    const density = vector ? Math.min(2400, Math.max(72, Math.ceil((72 * 160) / Math.max(meta.width, meta.height)))) : undefined;
    const image = open(density).resize(160, 160, { fit: "inside", withoutEnlargement: !vector });
    const pixels = await image.clone().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bounds = logoPixels(new Uint8ClampedArray(pixels.data), pixels.info.width, pixels.info.height);
    // Nothing drawn, or a speck in an empty canvas.
    if (!bounds || bounds.width * bounds.height < 64) return null;
    const bytes = await image.webp({ lossless: true }).toBuffer();
    if (bytes.length > 100_000) return null;
    return { data: `data:image/webp;base64,${bytes.toString("base64")}`, square: ratio >= 0.75 && ratio <= 1.34 };
  } catch {
    return null;
  }
}

/**
 * Fetch candidates best-first and keep the first square mark. A wide logo is
 * kept only when nothing square turns up. At most `budget` images are fetched,
 * and two of any one kind: a theme that lists eight icon sizes usually ships
 * all eight or none.
 */
export async function resolveMark(candidates: MarkCandidate[], get: (url: string) => Promise<Fetched>, budget = 6): Promise<Mark | null> {
  let wide: Mark | null = null;
  let fetched = 0;
  const tries = new Map<MarkSource, number>();
  for (const c of candidates) {
    if (fetched >= budget) break;
    if (isGenericImageUrl(c.url) || (tries.get(c.source) ?? 0) >= 2) continue;
    tries.set(c.source, (tries.get(c.source) ?? 0) + 1);
    fetched++;
    const res = await get(c.url);
    if (!res.ok || /html|json|javascript|css|text\/plain/i.test(res.contentType) || isGenericImageUrl(res.url)) continue;
    const img = await markImage(res.body);
    if (!img) continue;
    const mark = { data: img.data, source: c.source, url: res.url };
    if (img.square) return mark;
    // Only an image declared as the logo may be wide; a wide social card or icon is a photo or a banner.
    if (c.source === "json-ld" || c.source === "logo-img") wide ??= mark;
  }
  return wide;
}
