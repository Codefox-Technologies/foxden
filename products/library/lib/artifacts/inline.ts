/**
 * What an artifact's frame is served (design §10): its stored HTML, rewritten for the
 * sandbox on every request, never stored. The stored version is the same for every reader; reader fields
 * are filled in the browser by the runtime, from the page's message.
 *
 * - Its own files are written in: stylesheets and scripts as `<style>` and `<script>`, fonts always and
 *   images up to the inline limit as `data:` URLs. Larger images, and video and audio always, are named
 *   by their hash on this frame's media path (`/_m/<token>/<hash>`), streamed and never inlined.
 * - Anything that names another origin, or a file the artifact does not have, is dropped (the author was
 *   told at save time). Hyperlinks stay: the runtime asks the page to open one, and the page asks the
 *   reader. With scripts off they are dropped too, since nothing could ask.
 * - What could load or navigate on its own is taken out: `<base>`, `<meta http-equiv>` (a refresh),
 *   every `<link>` (WebKit preconnects whatever the policy says), frames, objects and embeds, and form
 *   targets and pings.
 * - The runtime goes in first, before a line of the artifact runs.
 * - Every script the served page holds (the runtime, the page's own, its files written in, an SVG's) is given
 *   the answer's nonce, which the frame's second policy asks of a script element (csp.ts).
 *
 * The result is parsed again and refused if anything taken out came back (markup that reads one way to
 * a parser and another once serialised).
 */
import { defaultTreeAdapter, serialize } from "parse5";
import type { FrameMode } from "@/lib/db/schema";
import {
  attr,
  cssRefs,
  HTML_NS,
  isElement,
  parseDocument,
  rawText,
  removeAttr,
  resolveRef,
  resourceAttrs,
  rewriteCss,
  setAttr,
  srcsetParts,
  walk,
  type AssetCategory,
  type Element,
} from "./parse";

export interface ServedAsset {
  path: string;
  hash: string;
  contentType: string;
  size: number;
  category: AssetCategory;
}

export interface RenderInput {
  html: string;
  assets: ReadonlyMap<string, ServedAsset>;
  /** An asset's bytes (only ever one the page writes in). */
  read: (hash: string) => Promise<Buffer>;
  /** Where a streamed asset is served for this frame. */
  mediaUrl: (hash: string) => string;
  inlineMaxBytes: number;
  mode: FrameMode;
  /** The runtime's source, for a frame with scripts on. */
  runtime: string | null;
  /** This answer's nonce, for a frame with scripts on: every script served carries it (csp.ts `scriptNoncePolicy`). */
  nonce?: string | null;
}

/** Elements that load or navigate on their own, removed wherever they are. */
const REMOVED = new Set(["base", "iframe", "frame", "frameset", "object", "embed", "portal", "fencedframe", "applet"]);
const MAX_IMPORT_DEPTH = 5;

const escapeScript = (js: string) => js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const escapeStyle = (css: string) => css.replace(/<\/(style)/gi, "<\\/$1");

/** A `<style>` or `<script>` holding `text`, in the namespace of the element it replaces (SVG's escapes its text). */
function textElement(tag: "style" | "script", text: string, attrs: Element["attrs"] = [], ns: string = HTML_NS): Element {
  const el = defaultTreeAdapter.createElement(tag, ns as never, attrs);
  defaultTreeAdapter.insertText(el, text);
  return el;
}

function replace(old: Element, next: Element | null): void {
  const parent = old.parentNode;
  if (!parent) return;
  const i = parent.childNodes.indexOf(old);
  if (next) {
    next.parentNode = parent;
    parent.childNodes.splice(i, 1, next);
  } else parent.childNodes.splice(i, 1);
}

/** Whether a hyperlink stays when scripts are off: only one within the page. */
const keepsLink = (href: string) => href.trim().startsWith("#");

export async function renderFrame(input: RenderInput): Promise<string> {
  const scripting = input.mode === "scripts";
  const doc = parseDocument(input.html, scripting);
  const memo = new Map<string, Promise<Buffer>>();
  const bytes = (a: ServedAsset) => memo.get(a.hash) ?? memo.set(a.hash, input.read(a.hash)).get(a.hash)!;
  const dataUrl = async (a: ServedAsset) => `data:${a.contentType};base64,${(await bytes(a)).toString("base64")}`;

  /** What a reference to something to show becomes: a data URL, a media URL, or null (dropped). */
  const media = async (ref: string, from: string): Promise<string | null> => {
    const r = resolveRef(ref, from);
    if (r.kind === "keep") return ref;
    const a = r.kind === "asset" ? input.assets.get(r.path) : undefined;
    if (!a) return null;
    if (a.category === "image") return a.size <= input.inlineMaxBytes ? dataUrl(a) : input.mediaUrl(a.hash);
    if (a.category === "video" || a.category === "audio" || a.category === "track") return input.mediaUrl(a.hash);
    return null;
  };

  /** A stylesheet's text with what it names written in, from the file at `from`. */
  const css = async (sheet: string, from: string, depth: number, seen: Set<string>): Promise<string> => {
    const urls = new Map<string, string | null>();
    const imports = new Map<string, string>();
    for (const c of cssRefs(sheet)) {
      if (c.isImport) {
        const r = resolveRef(c.ref, from);
        const a = r.kind === "asset" ? input.assets.get(r.path) : undefined;
        imports.set(c.ref, a && a.category === "style" && depth < MAX_IMPORT_DEPTH && !seen.has(a.path) ? await css((await bytes(a)).toString("utf8"), a.path, depth + 1, new Set([...seen, a.path])) : "");
      } else if (!urls.has(c.ref)) {
        const r = resolveRef(c.ref, from);
        const a = r.kind === "asset" ? input.assets.get(r.path) : undefined;
        urls.set(c.ref, a?.category === "font" ? await dataUrl(a) : await media(c.ref, from));
      }
    }
    return rewriteCss(sheet, (ref) => (urls.has(ref) ? urls.get(ref)! : null), (ref, mq) => {
      const text = imports.get(ref) ?? "";
      return text && mq ? `@media ${mq} {\n${text}\n}` : text;
    });
  };

  const elements: Element[] = [];
  walk(doc, (el) => void elements.push(el));
  let head: Element | null = null;
  for (const el of elements) {
    const html = el.namespaceURI === HTML_NS;
    if (html && el.tagName === "head" && !head) head = el;
    if (REMOVED.has(el.tagName) || (html && el.tagName === "meta" && attr(el, "http-equiv") !== null)) {
      replace(el, null);
      continue;
    }
    if (html && el.tagName === "link") {
      const rel = (attr(el, "rel") ?? "").toLowerCase().split(/\s+/);
      const r = rel.includes("stylesheet") ? resolveRef(attr(el, "href") ?? "") : null;
      const a = r?.kind === "asset" ? input.assets.get(r.path) : undefined;
      const media_ = attr(el, "media");
      replace(el, a?.category === "style" ? textElement("style", escapeStyle(await css((await bytes(a)).toString("utf8"), a.path, 0, new Set([a.path]))), media_ ? [{ name: "media", value: media_ }] : []) : null);
      continue;
    }
    if (el.tagName === "script") {
      if (!scripting) {
        replace(el, null);
        continue;
      }
      const src = html ? attr(el, "src") : null;
      if (src !== null) {
        const r = resolveRef(src);
        const a = r.kind === "asset" ? input.assets.get(r.path) : undefined;
        if (a?.category !== "script") {
          replace(el, null);
          continue;
        }
        replace(el, textElement("script", escapeScript((await bytes(a)).toString("utf8")), el.attrs.filter((x) => x.name !== "src" && x.name !== "integrity" && x.name !== "crossorigin")));
        continue;
      }
    }
    for (const a of resourceAttrs(el)) {
      if (a.name === "srcset") {
        const kept: string[] = [];
        for (const p of srcsetParts(a.value)) {
          const next = await media(p.url, "index.html");
          if (next) kept.push(`${next}${p.rest}`);
        }
        if (kept.length) setAttr(el, "srcset", kept.join(", "));
        else removeAttr(el, "srcset");
        continue;
      }
      const next = await media(a.value, "index.html");
      if (next === null) removeAttr(el, a.name, a.ns);
      else if (a.ns) el.attrs.find((x) => x.name === a.name && x.namespace === a.ns)!.value = next;
      else setAttr(el, a.name, next);
    }
    if (el.tagName === "style") {
      const sheet = rawText(el);
      const text = await css(sheet, "index.html", 0, new Set());
      replace(el, textElement("style", html ? escapeStyle(text) : text, el.attrs, el.namespaceURI));
      continue;
    }
    for (const name of ["action", "formaction", "ping"]) removeAttr(el, name);
    const style = attr(el, "style");
    if (style) setAttr(el, "style", await css(style, "index.html", 0, new Set()));
    if (!scripting) {
      el.attrs = el.attrs.filter((x) => !/^on/i.test(x.name));
      if ((el.tagName === "a" || el.tagName === "area") && !keepsLink(attr(el, "href") ?? "#")) removeAttr(el, "href");
      const xlink = el.attrs.find((x) => x.name === "href" && x.namespace);
      if (el.tagName === "a" && xlink && !keepsLink(xlink.value)) el.attrs = el.attrs.filter((x) => x !== xlink);
    }
  }

  if (input.runtime && head) {
    const script = textElement("script", escapeScript(input.runtime));
    script.parentNode = head;
    head.childNodes.unshift(script);
  }
  const nonce = scripting ? (input.nonce ?? null) : null;
  // Whatever is left of the tree now, a template's content included: what was replaced above is no longer `elements`.
  if (nonce) walk(doc, (el) => void (el.tagName === "script" && setAttr(el, "nonce", nonce)));
  const out = serialize(doc);
  assertClean(out, scripting, nonce);
  return out;
}

/**
 * The served page, parsed as the browser will: nothing that loads or navigates on its own may be in it, and where
 * the answer has a nonce, no script without it.
 */
export function assertClean(html: string, scripting: boolean, nonce: string | null = null): void {
  const found: string[] = [];
  walk(parseDocument(html, scripting), (el) => {
    if (REMOVED.has(el.tagName) || el.tagName === "link" || (el.tagName === "meta" && attr(el, "http-equiv") !== null)) found.push(el.tagName);
    if (nonce && el.tagName === "script" && attr(el, "nonce") !== nonce) found.push("a script without the answer's nonce");
  });
  if (found.length) throw new Error(`an artifact's served page still holds ${[...new Set(found)].join(", ")}`);
}

export { isElement };
