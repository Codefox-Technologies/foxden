/**
 * What the renderer prints (design §10, §16.8): a page as one HTML document that
 * needs nothing from anywhere.
 *
 * A doc goes through the codec (`markdownToDoc`) and is written out by the schema's own DOM rules, as
 * the reading view draws it, as a string (there is no DOM in the extractor's process): every element
 * comes from those rules and every piece of text is escaped, so nothing in a version is ever parsed as
 * HTML. Library's own images are written in as `data:` URLs from what the caller read for the person
 * who asked (`images`, by the `src` the doc names them with); another site's image is never fetched and
 * prints as a placeholder naming its site (§16.8), as does an image that person could not open. Links
 * keep their address (http, https or mailto only), a page link its words. The frontmatter is left out:
 * it is the page's properties, not its text. Brand, title and the day the version was saved head the
 * first page; the footer names the brand and title on every page. A version's number or name is never
 * printed: the PDF may go to a client (a room shows it), and a shared page shows them the day, not a
 * number. The output is a function of its input alone: the same version prints the same bytes.
 *
 * An artifact goes through WS3's inliner (lib/artifacts/inline.ts) with every asset written in, no
 * runtime (so reader fields stay empty, as the stored version has them), scripts on unless the version
 * was flagged for trying to leave its frame. Either way a content security policy that allows nothing
 * from the network heads the page: the third refusal, after the renderer's container and its browser.
 */
import { readFileSync } from "node:fs";
import { isImageSize } from "@/lib/editor/image-size";
import path from "node:path";
import type { DOMOutputSpec, Mark, Node } from "@tiptap/pm/model";
import { markdownToDoc } from "@/lib/doc/codec";
import { imageHost, isExternalImage } from "@/lib/editor/external-images";
import { renderFrame, type ServedAsset } from "@/lib/artifacts/inline";

/** The page options the renderer takes: the suite's (`@codefox/shared/render/client`, packages/renderer). */
export type { RenderPage } from "@codefox/shared/render/client";
import type { RenderPage } from "@codefox/shared/render/client";
import { printAccentCss } from "@codefox/shared/render/brand";

/** Whose brand the page wears: the suite's rule (`@codefox/shared/render/brand`). */
export type { PrintBrand } from "@codefox/shared/render/brand";
import type { PrintBrand } from "@codefox/shared/render/brand";

export interface DocPrintInput {
  title: string;
  markdown: string;
  /** When the version was saved: printed as its day, in UTC, so the same version prints the same bytes. */
  savedAt: Date;
  brand: PrintBrand;
  /** Library's own images, by the `src` the doc names each with, as `data:` URLs. */
  images: ReadonlyMap<string, string>;
  /** Where a link that names a path on Library itself goes (BASE_URL). */
  origin: string;
}

export const DOC_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
export const ARTIFACT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/** Library's own image path, whichever doc page names it. */
export const OWN_IMAGE = /^\/api\/pages\/([A-Za-z0-9_-]+)\/images\/([0-9a-f]{64})$/;
/** A raster image written into the markdown itself: it needs nothing fetched. */
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/;

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
let styles: { tokens: string; print: string } | undefined;
/** The brand's tokens and the chassis' roles (every colour the print names), and the print stylesheet. */
function printStyles() {
  return (styles ??= {
    tokens: ["packages/brand/dist/core.css", "packages/brand/dist/product-library.css", "packages/brand/css/den.css"].map(read).join("\n"),
    print: read("lib/render/print.css"),
  });
}

const VOID = new Set(["area", "br", "col", "hr", "img", "input", "source", "track", "wbr"]);
const NAME = /^[a-zA-Z_][-a-zA-Z0-9_.]*$/;
export const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

function attrs(a: Record<string, unknown> | null | undefined): string {
  if (!a) return "";
  let out = "";
  // As ProseMirror's serializer sets them: every value but null as its string (a task's `"false"` too).
  for (const [k, v] of Object.entries(a)) {
    if (v === null || v === undefined || !NAME.test(k) || /^on/i.test(k)) continue;
    out += v === "" ? ` ${k}` : ` ${k}="${escAttr(String(v))}"`;
  }
  return out;
}

const isAttrs = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A DOM output spec as HTML, `hole()` where its content goes. The schema's rules are arrays and strings only. */
function fromSpec(s: DOMOutputSpec, hole: () => string): string {
  if (typeof s === "string") return escText(s);
  if (!Array.isArray(s)) throw new Error("a print spec holds a DOM node: the schema's rules must be arrays");
  const [rawTag, ...rest] = s as unknown as [string, ...unknown[]];
  const tag = String(rawTag).split(" ").pop()!.toLowerCase();
  if (!NAME.test(tag) || tag === "script" || tag === "style") return "";
  let i = 0;
  let a: Record<string, unknown> | null = null;
  if (rest.length && (rest[0] === null || isAttrs(rest[0]))) {
    a = rest[0] as Record<string, unknown> | null;
    i = 1;
  }
  let inner = "";
  for (; i < rest.length; i++) inner += rest[i] === 0 ? hole() : fromSpec(rest[i] as DOMOutputSpec, hole);
  return VOID.has(tag) ? `<${tag}${attrs(a)}>` : `<${tag}${attrs(a)}>${inner}</${tag}>`;
}

/** A link's address as a PDF keeps it: the web or mail, or a path on Library made whole; anything else is dropped. */
function safeHref(href: unknown, origin: string): string | null {
  const h = String(href ?? "").trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (h.startsWith("/") && !h.startsWith("//")) return `${origin}${h}`;
  return null;
}

interface Ctx {
  images: ReadonlyMap<string, string>;
  origin: string;
}

function withMarks(marks: readonly Mark[], html: string, ctx: Ctx): string {
  // The first mark is the outermost, as ProseMirror's serializer nests them.
  return marks.reduceRight((inner, m) => {
    if (m.type.name === "link") {
      const href = safeHref(m.attrs.href, ctx.origin);
      return href ? `<a href="${escAttr(href)}"${m.attrs.title ? ` title="${escAttr(String(m.attrs.title))}"` : ""}>${inner}</a>` : inner;
    }
    const toDOM = m.type.spec.toDOM;
    return toDOM ? fromSpec(toDOM(m, true), () => inner) : inner;
  }, html);
}

function image(attrs: Record<string, unknown>, ctx: Ctx): string {
  const src = String(attrs.src ?? "");
  const alt = attrs.alt ? String(attrs.alt) : "";
  const shown = ctx.images.get(src) ?? (DATA_IMAGE.test(src) ? src : null);
  if (shown) return `<img src="${escAttr(shown)}"${alt ? ` alt="${escAttr(alt)}"` : ""}${isImageSize(attrs.size) ? ` data-size="${attrs.size}"` : ""}>`;
  const what = isExternalImage(src) ? `Image from ${imageHost(src)}, not included` : "An image that could not be included";
  return `<span class="lib-print-image">${escText(alt ? `${what}: ${alt}` : what)}</span>`;
}

function serialize(n: Node, ctx: Ctx): string {
  if (n.isText) return withMarks(n.marks, escText(n.text ?? ""), ctx);
  if (n.type.name === "frontmatter") return "";
  if (n.type.name === "image") return withMarks(n.marks, image(n.attrs, ctx), ctx);
  const inner = () => children(n, ctx);
  const toDOM = n.type.spec.toDOM;
  const html = toDOM ? fromSpec(toDOM(n), inner) : inner();
  return n.isInline ? withMarks(n.marks, html, ctx) : html;
}

function children(n: Node, ctx: Ctx): string {
  let out = "";
  n.forEach((child) => (out += serialize(child, ctx)));
  return out;
}

/** A doc's version as the page the renderer prints. */
export function docHtml(input: DocPrintInput): string {
  const { tokens, print } = printStyles();
  const ctx: Ctx = { images: input.images, origin: input.origin.replace(/\/+$/, "") };
  const body = children(markdownToDoc(input.markdown), ctx);
  const brand = input.brand;
  const logo = brand.logo ? `<img class="lib-print-logo" src="${escAttr(brand.logo)}" alt="">` : "";
  const meta = `Saved ${savedDay(input.savedAt)}`;
  return [
    "<!doctype html>",
    `<html lang="en-GB"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">`,
    `<title>${escText(input.title)}</title>`,
    `<style>${tokens}\n${printAccentCss(brand.accent)}\n${print}</style>`,
    `</head><body>`,
    `<header class="lib-print-head">${logo}<span class="lib-print-brand">${escText(brand.name)}</span></header>`,
    `<h1 class="lib-print-title">${escText(input.title)}</h1>`,
    `<p class="lib-print-meta">${escText(meta)}</p>`,
    `<main class="lib-print-body">${body}</main>`,
    `</body></html>`,
    "",
  ].join("\n");
}

/** The day a version was saved, as the PDF prints it: "25 November 2026". */
function savedDay(at: Date): string {
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** A doc's paper, margins and footer: the brand, the title and the page number, on every page. */
export function docPage(input: { title: string; brand: PrintBrand }): RenderPage {
  const { tokens } = printStyles();
  const style = `${tokens}\n${printAccentCss(input.brand.accent)}\n.f { box-sizing: border-box; width: 100%; padding: 0 18mm; display: flex; justify-content: space-between; gap: 12pt; color: var(--fx-muted); font-family: "Source Sans 3", "Liberation Sans", sans-serif; font-size: 7.5pt; } .f span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`;
  return {
    size: input.brand.paper,
    margin: { top: 16, right: 18, bottom: 18, left: 18 },
    header: "<span></span>",
    footer: `<style>${style}</style><div class="f"><span>${escText(input.brand.name)}</span><span>${escText(input.title)}</span><span><span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
  };
}

/** The policy at the head of a page the renderer prints: the first thing parsed, before any of the page. */
export function withPolicy(html: string, policy: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  return head ? `${html.slice(0, head.index + head[0].length)}${meta}${html.slice(head.index + head[0].length)}` : `${meta}${html}`;
}

/**
 * An artifact's version as the page the renderer prints: WS3's inliner with every asset written in
 * (a PDF streams nothing), no runtime, and scripts off if the version was flagged.
 */
export async function artifactHtml(input: { html: string; assets: readonly ServedAsset[]; read: (hash: string) => Promise<Buffer>; scripts: boolean }): Promise<string> {
  const out = await renderFrame({
    html: input.html,
    assets: new Map(input.assets.map((a) => [a.path, a])),
    read: input.read,
    // Video and audio cannot be in a PDF: an empty data URL, which loads nothing.
    mediaUrl: () => "data:,",
    inlineMaxBytes: Number.POSITIVE_INFINITY,
    mode: input.scripts ? "scripts" : "static",
    runtime: null,
  });
  return withPolicy(out, ARTIFACT_CSP);
}

/** An artifact prints on the brand's paper with no margins, unless its own `@page` says otherwise. */
export const artifactPage = (brand: PrintBrand): RenderPage => ({ size: brand.paper, margin: { top: 0, right: 0, bottom: 0, left: 0 }, cssPageSize: true });
