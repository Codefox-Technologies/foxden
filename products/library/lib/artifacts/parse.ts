/**
 * Reading an artifact's HTML (design §10) with parse5, the HTML standard's own tree
 * construction, so what is read here is what a browser builds. The rest of `lib/artifacts/` works on
 * these trees: at save (`analyseArtifact`: its sections, reader fields and references), for search
 * (`visibleText`), and to serve it (`inline.ts`).
 *
 * An artifact's files are named by paths relative to its root, where its HTML entry sits (a zip's
 * `index.html`). A reference resolves against the file it is written in (the HTML, or a stylesheet),
 * as a browser resolves it against a URL, and is one of: one of the artifact's own files; something the
 * frame keeps as it is (`data:`, `blob:`, a fragment, `javascript:`, `about:`); or anything else, which
 * names another origin or a file the artifact does not have, and is dropped when served.
 */
import { parse, type DefaultTreeAdapterTypes as T } from "parse5";
import type { ArtifactSection, DroppedReference } from "@/lib/db/schema";

export type Node = T.Node;
export type Element = T.Element;
export type ParentNode = T.ParentNode;

export const HTML_NS = "http://www.w3.org/1999/xhtml";
export const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** The reader fields a page may ask for (§10: "a small fixed set"); the parent passes their values in. */
export const READER_FIELDS = ["first_name", "last_name", "name", "company", "email"] as const;
export type ReaderField = (typeof READER_FIELDS)[number];
export const isReaderField = (f: string): f is ReaderField => (READER_FIELDS as readonly string[]).includes(f);

export const MAX_SECTIONS = 200;

/** Parses a whole document. `scripting` decides how `<noscript>` reads, so it must match the frame's mode. */
export function parseDocument(html: string, scripting = true): T.Document {
  return parse(html, { scriptingEnabled: scripting });
}

export const isElement = (n: Node): n is Element => "tagName" in n;
export const isText = (n: Node): n is T.TextNode => n.nodeName === "#text";

/** Every element under `root`, a template's content included, in document order; `visit` returning false skips its subtree. */
export function walk(root: ParentNode, visit: (el: Element) => boolean | void): void {
  const stack: Node[] = [...root.childNodes].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (!isElement(n)) continue;
    if (visit(n) === false) continue;
    const kids = n.nodeName === "template" && "content" in n ? (n as T.Template).content.childNodes : n.childNodes;
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
}

export const attr = (el: Element, name: string, ns?: string): string | null =>
  el.attrs.find((a) => a.name === name && (ns === undefined ? !a.namespace : a.namespace === ns))?.value ?? null;

export function setAttr(el: Element, name: string, value: string): void {
  const a = el.attrs.find((x) => x.name === name && !x.namespace);
  if (a) a.value = value;
  else el.attrs.push({ name, value });
}

export const removeAttr = (el: Element, name: string, ns?: string) => {
  el.attrs = el.attrs.filter((a) => !(a.name === name && (ns === undefined ? !a.namespace : a.namespace === ns)));
};

/** Text under a node, scripts and styles left out, whitespace collapsed. */
export function textOf(root: ParentNode): string {
  const out: string[] = [];
  const stack: Node[] = [...root.childNodes].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (isText(n)) out.push(n.value);
    else if (isElement(n) && !SKIP_TEXT.has(n.tagName)) for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i]!);
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}
const SKIP_TEXT = new Set(["script", "style", "template", "noscript", "head"]);

/** A `<style>` or `<script>` element's own text, as the parser kept it. */
export const rawText = (el: Element) => el.childNodes.filter(isText).map((t) => t.value).join("");

const ROOT = "https://artifact.invalid/";

export type Ref = { kind: "asset"; path: string } | { kind: "keep" } | { kind: "other"; ref: string };

/** What `ref`, written in the file at `from` (a path from the root), names. */
export function resolveRef(ref: string, from = "index.html"): Ref {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith("#")) return { kind: "keep" };
  if (/^(data|blob|about|javascript):/i.test(trimmed)) return { kind: "keep" };
  let url: URL;
  try {
    url = new URL(trimmed, ROOT + from);
  } catch {
    return { kind: "other", ref: trimmed };
  }
  if (url.origin !== new URL(ROOT).origin) return { kind: "other", ref: trimmed };
  try {
    return { kind: "asset", path: decodeURIComponent(url.pathname.slice(1)) };
  } catch {
    return { kind: "other", ref: trimmed };
  }
}

/** What a file of an artifact is to its page. `other`: a file the page cannot use, kept with the folder and never served. */
export type AssetCategory = "image" | "video" | "audio" | "font" | "style" | "script" | "track" | "other";

const TYPES: Record<string, [string, AssetCategory]> = {
  png: ["image/png", "image"],
  jpg: ["image/jpeg", "image"],
  jpeg: ["image/jpeg", "image"],
  gif: ["image/gif", "image"],
  webp: ["image/webp", "image"],
  avif: ["image/avif", "image"],
  svg: ["image/svg+xml", "image"],
  ico: ["image/x-icon", "image"],
  mp4: ["video/mp4", "video"],
  m4v: ["video/mp4", "video"],
  webm: ["video/webm", "video"],
  mov: ["video/quicktime", "video"],
  mp3: ["audio/mpeg", "audio"],
  m4a: ["audio/mp4", "audio"],
  ogg: ["audio/ogg", "audio"],
  oga: ["audio/ogg", "audio"],
  wav: ["audio/wav", "audio"],
  woff: ["font/woff", "font"],
  woff2: ["font/woff2", "font"],
  ttf: ["font/ttf", "font"],
  otf: ["font/otf", "font"],
  css: ["text/css", "style"],
  js: ["text/javascript", "script"],
  mjs: ["text/javascript", "script"],
  vtt: ["text/vtt", "track"],
};

/** An asset's type and what it is, from its name; null for a file an artifact's page cannot use. */
export function assetType(path: string): { contentType: string; category: AssetCategory } | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  const t = ext ? TYPES[ext] : undefined;
  return t ? { contentType: t[0], category: t[1] } : null;
}

/** The type and kind a file is kept with: its own, or for a file a page cannot use, opaque bytes of kind `other`. */
export const keptType = (path: string): { contentType: string; category: AssetCategory } => assetType(path) ?? { contentType: "application/octet-stream", category: "other" };

/** What a page is served of its folder by address: pictures, video, audio and captions. Everything else it uses is written into it. */
export const isMedia = (category: AssetCategory) => category === "image" || category === "video" || category === "audio" || category === "track";

/**
 * What a frame's own folder answers at a file's path (folder.ts): pictures, video and audio. Not captions: a sealed
 * frame is another origin to every address, and a browser takes captions from a page's own origin alone, so none
 * loads in one by any address.
 */
export const isFolderMedia = (category: AssetCategory) => category === "image" || category === "video" || category === "audio";

/** Whether an asset is text a credential could be written in (§16.4). */
export const isTextAsset = (category: AssetCategory, contentType: string) =>
  category === "style" || category === "script" || category === "track" || contentType === "image/svg+xml";

/**
 * Whether a scan for credentials reads a kept file (§16.4): one that is text by its kind, and every file of no kind
 * a page uses (a README, a data file, an .env), whatever its bytes look like, since text is not always UTF-8 and
 * bytes that are not text hold nothing a scan finds. A picture, a film, sound and a font are not read.
 */
export const scansAsText = (category: AssetCategory, contentType: string) => isTextAsset(category, contentType) || category === "other";

/** A file's bytes as the text a scan reads: UTF-16 where it says so at its head, else UTF-8 (which reads every ASCII credential in any single-byte text too). */
export function scanText(bytes: Uint8Array): string {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  return new TextDecoder(utf16 ?? "utf-8").decode(bytes);
}

/** A path an artifact may name a file with: relative, no `..`, no backslash, at most 500 characters. */
export function cleanAssetPath(raw: string): string | null {
  const p = raw.replace(/^\.\//, "");
  if (!p || p.length > 500 || p.startsWith("/") || p.includes("\\") || p.split("/").some((s) => s === ".." || s === "." || s === "")) return null;
  return p;
}

/** Where an element names a resource it loads, attribute by attribute. Hyperlinks are not among them. */
const RESOURCE_ATTRS: Record<string, string[]> = {
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  input: ["src"],
  script: ["src"],
  body: ["background"],
  table: ["background"],
  td: ["background"],
  th: ["background"],
};
/** SVG elements that load what their `href` (or `xlink:href`) names. */
const SVG_RESOURCE = new Set(["image", "use", "feImage", "script"]);

export interface AttrRef {
  el: Element;
  name: string;
  ns?: string;
  value: string;
}

/** Every resource attribute on an element (HTML and SVG), with its value. */
export function resourceAttrs(el: Element): AttrRef[] {
  const out: AttrRef[] = [];
  if (el.namespaceURI === HTML_NS) {
    for (const name of RESOURCE_ATTRS[el.tagName] ?? []) {
      const value = attr(el, name);
      if (value !== null) out.push({ el, name, value });
    }
  } else if (el.namespaceURI === SVG_NS && SVG_RESOURCE.has(el.tagName)) {
    const href = attr(el, "href");
    if (href !== null) out.push({ el, name: "href", value: href });
    const xlink = attr(el, "href", XLINK_NS);
    if (xlink !== null) out.push({ el, name: "href", ns: XLINK_NS, value: xlink });
  }
  return out;
}

/** The URLs in a `srcset`, each with the rest of its candidate. */
export function srcsetParts(value: string): Array<{ url: string; rest: string }> {
  return value
    .split(/,(?=\s*\S)/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const m = /^(\S+)(\s.*)?$/.exec(c)!;
      return { url: m[1]!, rest: m[2] ?? "" };
    });
}

const CSS_URL = /url\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([^)\s"']*))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)|"([^"]*)"|'([^']*)')([^;]*);?/gi;

/** Every `url(...)` and `@import` a stylesheet names. */
export function cssRefs(css: string): Array<{ ref: string; isImport: boolean }> {
  const out: Array<{ ref: string; isImport: boolean }> = [];
  for (const m of css.matchAll(CSS_IMPORT)) out.push({ ref: m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "", isImport: true });
  const withoutImports = css.replace(CSS_IMPORT, "");
  for (const m of withoutImports.matchAll(CSS_URL)) out.push({ ref: m[1] ?? m[2] ?? m[3] ?? "", isImport: false });
  return out;
}

/**
 * A stylesheet with each reference replaced: `url` gives what a `url(...)` becomes (null: `none`), and
 * `importText` what an `@import` becomes (the imported sheet's own text, rewritten, or "" to drop it).
 */
export function rewriteCss(css: string, url: (ref: string) => string | null, importText: (ref: string, media: string) => string): string {
  // Imports are held out while this sheet's own urls are rewritten (an imported sheet's are already),
  // behind a NUL mark a stylesheet cannot carry (CSS reads NUL as U+FFFD).
  const imported: string[] = [];
  const holed = css.replace(/\0/g, "�").replace(CSS_IMPORT, (_m, a, b, c, d, e, media: string) => {
    imported.push(importText(a ?? b ?? c ?? d ?? e ?? "", media.trim()));
    return `\0${imported.length - 1}\0`;
  });
  const urls = holed.replace(CSS_URL, (_m, a, b, c) => {
    const next = url(a ?? b ?? c ?? "");
    return next === null ? "none" : `url("${next.replace(/["\\\n]/g, (ch) => `\\${ch === "\n" ? "a " : ch}`)}")`;
  });
  return urls.replace(/\0(\d+)\0/g, (_m, i: string) => imported[Number(i)] ?? "");
}

/** An element that marks a section: `data-section`, or the old data room generator's `data-sec`. */
export const sectionId = (el: Element) => attr(el, "data-section") ?? attr(el, "data-sec");

/**
 * What a version holds beside its HTML (design §10), from the files a save was given and those of the version it
 * replaces. A zip is the whole folder: it keeps what the zip holds, and of the version before only what the page
 * still names and the zip left out. Anything else adds to the folder: every file of the version before is kept, and
 * a file given takes the place of the one at its path. `named` is what the HTML and the stylesheets it loads name
 * (`analyseArtifact`'s `used`).
 */
export function keptPaths(given: Iterable<string>, carried: Iterable<string>, named: ReadonlySet<string>, whole: boolean): string[] {
  const kept = new Set(given);
  for (const path of carried) if (!whole || named.has(path)) kept.add(path);
  return [...kept].sort();
}

/** Kept scripts, stylesheets and fonts that nothing names, which therefore never load: a tag its author forgot. */
export const unnamedPaths = (kept: readonly string[], named: ReadonlySet<string>) =>
  kept.filter((path) => !named.has(path) && ["script", "style", "font"].includes(keptType(path).category));

/**
 * Kept pictures, video and audio that nothing in the page's HTML or stylesheets names. Each still answers at its
 * path (folder.ts): to the page's own script, which may build the address, and so to anyone the page is shown to.
 */
export const byPathAlone = (kept: readonly string[], named: ReadonlySet<string>) => kept.filter((path) => !named.has(path) && isFolderMedia(keptType(path).category));

export interface Analysis {
  /** The page says it is an app (`<html data-frame="window">`): it is shown in a frame the size of the screen. */
  window: boolean;
  sections: ArtifactSection[];
  readerFields: ReaderField[];
  /** Reader fields the HTML asks for that Library does not fill. */
  unknownReaderFields: string[];
  /** Every asset path the HTML (and the stylesheets it loads) names. */
  used: Set<string>;
  dropped: DroppedReference[];
}

/**
 * What a save reads from an artifact: its sections, its reader fields and which of its files it uses,
 * and the references that will be dropped when it is served. `assets` is every file the version will
 * hold besides its HTML, and `text` reads a stylesheet among them (to follow what it names in turn).
 */
export function analyseArtifact(html: string, assets: ReadonlySet<string>, text: (path: string) => string | null): Analysis {
  const doc = parseDocument(html);
  const used = new Set<string>();
  const dropped = new Map<string, DroppedReference>();
  const drop = (ref: string, why: DroppedReference["why"]) => dropped.size < 200 && !dropped.has(ref) && dropped.set(ref, { ref, why });

  const byId = new Map<string, Element>();
  walk(doc, (el) => {
    const id = attr(el, "id");
    if (id && !byId.has(id)) byId.set(id, el);
  });

  const seenCss = new Set<string>();
  const follow = (ref: string, from: string, wanted: "resource" | "style" | "script") => {
    const r = resolveRef(ref, from);
    if (r.kind === "keep") return;
    if (r.kind === "other") return drop(ref, "other-origin");
    if (!assets.has(r.path)) return drop(ref, "missing");
    const type = assetType(r.path);
    if (!type || (wanted === "style" && type.category !== "style") || (wanted === "script" && type.category !== "script")) return drop(ref, "unsupported");
    used.add(r.path);
    if (type.category === "style" && !seenCss.has(r.path)) {
      seenCss.add(r.path);
      for (const c of cssRefs(text(r.path) ?? "")) follow(c.ref, r.path, c.isImport ? "style" : "resource");
    }
  };
  const css = (sheet: string) => cssRefs(sheet).forEach((c) => follow(c.ref, "index.html", c.isImport ? "style" : "resource"));

  const sections: ArtifactSection[] = [];
  const fields = new Set<string>();
  walk(doc, (el) => {
    for (const a of resourceAttrs(el)) {
      if (a.name === "srcset") srcsetParts(a.value).forEach((p) => follow(p.url, "index.html", "resource"));
      else follow(a.value, "index.html", el.tagName === "script" ? "script" : "resource");
    }
    if (el.namespaceURI === HTML_NS && el.tagName === "link") {
      const rel = (attr(el, "rel") ?? "").toLowerCase().split(/\s+/);
      const href = attr(el, "href");
      if (href !== null) {
        if (rel.includes("stylesheet")) follow(href, "index.html", "style");
        else if (!rel.includes("icon")) drop(href, resolveRef(href).kind === "other" ? "other-origin" : "unsupported");
      }
    }
    if (el.tagName === "style") css(rawText(el));
    const style = attr(el, "style");
    if (style) css(style);
    const id = sectionId(el);
    if (id !== null && sections.length < MAX_SECTIONS) {
      const sid = (id.trim() || attr(el, "id") || `section-${sections.length + 1}`).slice(0, 200);
      if (!sections.some((s) => s.id === sid)) sections.push({ id: sid, title: sectionTitle(el, byId) || sid });
    }
    const field = attr(el, "data-reader-field");
    if (field !== null) fields.add(field.trim());
  });
  const root = doc.childNodes.find(isElement);
  return {
    window: !!root && attr(root, "data-frame") === "window",
    sections,
    readerFields: [...fields].filter(isReaderField),
    unknownReaderFields: [...fields].filter((f) => !isReaderField(f)),
    used,
    dropped: [...dropped.values()],
  };
}

/** A section's title: what labels it (`aria-label`, `aria-labelledby`), else its first heading. */
function sectionTitle(el: Element, byId: Map<string, Element>): string {
  const label = attr(el, "aria-label")?.trim();
  if (label) return label.slice(0, 200);
  const by = attr(el, "aria-labelledby");
  if (by) {
    const text = by.split(/\s+/).map((id) => byId.get(id)).filter(Boolean).map((h) => textOf(h!)).join(" ").trim();
    if (text) return text.slice(0, 200);
  }
  let heading = "";
  walk(el, (child) => {
    if (heading) return false;
    if (/^h[1-6]$/.test(child.tagName)) heading = textOf(child);
  });
  return heading.slice(0, 200);
}

/** What a reader sees of an artifact, as text: for search (the extractor), never for display. */
export function visibleText(html: string): string {
  const doc = parseDocument(html);
  const body = doc.childNodes.find(isElement)?.childNodes.find((n) => isElement(n) && n.tagName === "body") as Element | undefined;
  const title = (() => {
    let t = "";
    walk(doc, (el) => {
      if (el.tagName === "title" && !t) t = textOf(el);
      if (el.tagName === "body") return false;
    });
    return t;
  })();
  return [title, body ? textOf(body) : ""].filter(Boolean).join("\n");
}
