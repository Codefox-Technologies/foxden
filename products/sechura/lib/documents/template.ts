import sanitizeHtml from "sanitize-html";
import { z } from "zod/v3";

/**
 * Logic-less, Mustache-style, HTML-escaped by default. Pure (no I/O).
 * {{x}}: escaped
 * {{{x}}}: rich text, sanitised to the allow-list, never raw (AI-written text stays text)
 * {{#x}}…{{/x}}: loop, or conditional (truthy)
 * {{^x}}…{{/x}}: inverted (empty)
 * {{.}}: the current item of a loop over plain values
 * Names resolve to the innermost loop item first. There are no partials, lambdas, set-delimiters or `{{&
 * }}`. A name that resolves to nothing renders as nothing.
 * Defence in depth: the WHOLE output is sanitised again, the CSS is checked, and the renderer serves the
 * result under CSP `script-src 'none'` with no network.
 */

export const MAX_TEMPLATE_BYTES = 200 * 1024;
export const MAX_CSS_BYTES = 64 * 1024;
const MAX_DEPTH = 6;
const MAX_NODES = 10_000;
/** Across one render: a template can't multiply its way past the renderer's limits. */
const MAX_ITERATIONS = 20_000;
/** Below the renderer's own (20 MB, images included). */
export const MAX_OUTPUT_BYTES = 18 * 1024 * 1024;

export class TemplateError extends Error {
  constructor(message: string, readonly offset?: number) { super(message); }
}

type Node =
  | { t: "text"; v: string }
  | { t: "var"; path: string[]; rich: boolean }
  | { t: "section"; path: string[]; inverted: boolean; children: Node[] };
export type TemplateAst = Node[];

const PATH_RE = /^(?:\.|[a-z_][a-z0-9_]{0,62}(?:\.[a-z_][a-z0-9_]{0,62}){0,5})$/i;
const TAG_RE = /\{\{\{([^{}]*)\}\}\}|\{\{([^{}]*)\}\}/g;
/** Whatever the data holds. */
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

function parsePath(raw: string, offset: number): string[] {
  const s = raw.trim();
  if (!PATH_RE.test(s)) throw new TemplateError(`Invalid tag "{{${raw.slice(0, 60)}}}".`, offset);
  const path = s === "." ? ["."] : s.split(".");
  if (path.some((p) => FORBIDDEN.has(p))) throw new TemplateError(`Invalid name "${s}".`, offset);
  return path;
}

export function parseTemplate(src: string): TemplateAst {
  if (Buffer.byteLength(src) > MAX_TEMPLATE_BYTES) throw new TemplateError("The template is larger than 200 KB.");
  const root: Node[] = [];
  const stack: Array<{ path: string[]; children: Node[]; offset: number }> = [{ path: [], children: root, offset: 0 }];
  let nodes = 0;
  let last = 0;
  const push = (n: Node) => {
    if (++nodes > MAX_NODES) throw new TemplateError("The template has too many tags.");
    stack[stack.length - 1]!.children.push(n);
  };
  for (const m of src.matchAll(TAG_RE)) {
    const at = m.index!;
    if (at > last) push({ t: "text", v: src.slice(last, at) });
    last = at + m[0].length;
    if (m[1] !== undefined) {
      push({ t: "var", path: parsePath(m[1], at), rich: true });
      continue;
    }
    const inner = m[2]!.trim();
    const sigil = inner[0];
    if (sigil === "#" || sigil === "^") {
      const path = parsePath(inner.slice(1), at);
      if (stack.length > MAX_DEPTH) throw new TemplateError("Sections are nested too deeply.", at);
      const node: Node = { t: "section", path, inverted: sigil === "^", children: [] };
      push(node);
      stack.push({ path, children: node.children, offset: at });
    } else if (sigil === "/") {
      const path = parsePath(inner.slice(1), at);
      const open = stack.pop();
      if (!open || stack.length === 0 || open.path.join(".") !== path.join("."))
        throw new TemplateError(`"{{/${path.join(".")}}}" doesn't close the open section.`, at);
    } else if (sigil === "!") {
      // A comment
    } else if (sigil === "&" || sigil === ">" || sigil === "=" || sigil === "{") {
      throw new TemplateError(`"{{${inner.slice(0, 40)}}}" isn't supported.`, at);
    } else {
      push({ t: "var", path: parsePath(inner, at), rich: false });
    }
  }
  if (last < src.length) push({ t: "text", v: src.slice(last) });
  if (stack.length !== 1) throw new TemplateError(`"{{#${stack[stack.length - 1]!.path.join(".")}}}" is never closed.`, stack[stack.length - 1]!.offset);
  return root;
}

/**
 * For deciding what to gather. A section that pushes its value as the context names it again with a `#` in
 * front (`#record.fields`): names inside resolve against it (snapshot.ts).
 */
export function referencedPaths(ast: TemplateAst): Set<string> {
  const out = new Set<string>();
  const walk = (ns: Node[]) => {
    for (const n of ns) {
      if (n.t === "text") continue;
      for (let i = 1; i <= n.path.length; i++) out.add(n.path.slice(0, i).join("."));
      if (n.t === "section" && !n.inverted) out.add(`#${n.path.join(".")}`);
      if (n.t === "section") walk(n.children);
    }
  };
  walk(ast);
  return out;
}

/**
 * Text however a template inserts it: `{{{ }}}` escapes AI-written text like `{{ }}`, instead of keeping
 * its markup. The text is a private field: no template path reaches past it.
 */
export class PlainText {
  readonly #text: string;
  constructor(text: string) { this.#text = text; }
  toString(): string { return this.#text; }
}

export type TemplateValue = string | number | boolean | null | undefined | PlainText | TemplateValue[] | { [k: string]: TemplateValue };

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;", "=": "&#61;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"'`=]/g, (c) => ESC[c]!);

const own = (o: unknown, k: string): boolean => !!o && typeof o === "object" && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k);

function lookup(stack: TemplateValue[], path: string[]): TemplateValue {
  if (path[0] === ".") return stack[stack.length - 1];
  let i = stack.length - 1;
  while (i >= 0 && !own(stack[i], path[0]!)) i--;
  if (i < 0) return undefined;
  let v: TemplateValue = (stack[i] as Record<string, TemplateValue>)[path[0]!];
  for (const k of path.slice(1)) {
    if (!own(v, k)) return undefined;
    v = (v as Record<string, TemplateValue>)[k];
  }
  return v;
}

const truthy = (v: TemplateValue): boolean =>
  v instanceof PlainText ? String(v) !== "" : Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== false && v !== "" && v !== 0;

const isPlain = (v: TemplateValue): boolean => v instanceof PlainText || (Array.isArray(v) && v.some((x) => x instanceof PlainText));

function scalarText(v: TemplateValue): string {
  if (v === null || v === undefined || v === false) return "";
  if (typeof v === "string") return v;
  if (v instanceof PlainText) return String(v);
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (v === true) return "Yes";
  if (Array.isArray(v)) return v.map((x) => (x instanceof PlainText ? String(x) : x)).filter((x) => typeof x === "string" || typeof x === "number").join(", ");
  return "";
}

export function renderTemplate(ast: TemplateAst, data: Record<string, TemplateValue>): string {
  const out: string[] = [];
  let size = 0;
  let iterations = 0;
  const emit = (s: string) => {
    size += s.length;
    if (size > MAX_OUTPUT_BYTES) throw new TemplateError("The document is too large.");
    out.push(s);
  };
  const walk = (nodes: Node[], stack: TemplateValue[]) => {
    for (const n of nodes) {
      if (n.t === "text") emit(n.v);
      else if (n.t === "var") {
        const v = lookup(stack, n.path);
        const text = scalarText(v);
        emit(n.rich && !isPlain(v) ? sanitizeRich(text) : escapeHtml(text));
      } else {
        const v = lookup(stack, n.path);
        if (n.inverted) { if (!truthy(v)) walk(n.children, stack); continue; }
        if (!truthy(v)) continue;
        const items = Array.isArray(v) ? v : [v];
        for (const item of items) {
          if (++iterations > MAX_ITERATIONS) throw new TemplateError("The template repeats too many times.");
          walk(n.children, item !== null && typeof item === "object" ? [...stack, item] : Array.isArray(v) ? [...stack, item] : stack);
        }
      }
    }
  };
  walk(ast, [data]);
  return out.join("");
}

const IMAGE_DATA_RE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/**
 * Imports, any url() that isn't a data: image, legacy script hooks, escapes (which could spell any of
 * these), and anything that closes a <style>. Checked on the RAW text: "/*" inside a string isn't a
 * comment to the browser, and stripping it hid a live url().
 */
function unsafeCss(css: string): string | null {
  const s = css;
  if (/[<>]/.test(s)) return "markup";
  if (/\\/.test(s)) return "escapes";
  if (/@import|@charset|@namespace/i.test(s)) return "imports";
  if (/expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|binding\s*:/i.test(s)) return "script";
  for (const m of s.matchAll(/url\s*\(\s*(['"]?)([^'")\s]*)/gi)) {
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(m[2]!) && !/^data:font\/(?:woff2?|ttf|otf);base64,/i.test(m[2]!)) return "url";
  }
  if (/image-set\s*\(|src\s*\(/i.test(s)) return "url";
  return null;
}

export function checkTemplateCss(css: string): void {
  if (Buffer.byteLength(css) > MAX_CSS_BYTES) throw new TemplateError("The stylesheet is larger than 64 KB.");
  const why = unsafeCss(css);
  if (why) throw new TemplateError(`The stylesheet can't use ${why === "url" ? "url() except data: images and fonts" : why === "imports" ? "@import" : why === "escapes" ? "backslash escapes" : why === "markup" ? "< or >" : "script hooks"}.`);
}

const TAGS = [
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "span", "br", "hr", "section", "header", "footer", "article", "main", "aside",
  "strong", "b", "em", "i", "u", "s", "small", "sub", "sup", "mark", "blockquote", "pre", "code",
  "ul", "ol", "li", "dl", "dt", "dd", "figure", "figcaption",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
  "img", "a",
];

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: TAGS,
  allowedAttributes: {
    "*": ["class", "style", "align", "title", "dir", "lang"],
    img: ["src", "alt", "width", "height"],
    td: ["colspan", "rowspan", "width", "valign"],
    th: ["colspan", "rowspan", "width", "valign", "scope"],
    col: ["span", "width"], colgroup: ["span", "width"],
    table: ["width"], ol: ["start", "type"], a: ["href", "name"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["data"] },
  allowedSchemesAppliedToAttributes: ["href", "src"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  // Never keep the TEXT of these either.
  nonTextTags: ["style", "script", "textarea", "option", "noscript", "title", "iframe", "object", "embed", "template", "svg", "math"],
  parser: { lowerCaseTags: true, lowerCaseAttributeNames: true },
  transformTags: {
    "*": (tagName, attribs) => {
      const a = { ...attribs };
      if (a.style !== undefined && unsafeCss(a.style)) delete a.style;
      if (tagName === "img" && (!a.src || !IMAGE_DATA_RE.test(a.src))) delete a.src;
      return { tagName, attribs: a };
    },
  },
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
};

export function sanitizeRich(html: string): string {
  return sanitizeHtml(html, SANITIZE);
}

export const PageSettings = z.object({
  format: z.enum(["A4", "Letter", "Legal", "A3", "A5"]).default("A4"),
  landscape: z.boolean().default(false),
  margin: z.string().regex(/^\d{1,3}(?:\.\d{1,2})?(?:mm|cm|in|px)$/).default("15mm"),
  pageNumbers: z.boolean().default(true),
}).strict();
export type PageSettingsT = z.infer<typeof PageSettings>;

const BASE_CSS = `
  html { font-family: "Liberation Sans", "DejaVu Sans", Arial, sans-serif; font-size: 10.5pt; color: #1a1a1a; line-height: 1.4; }
  h1 { font-size: 20pt; margin: 0 0 8pt; } h2 { font-size: 14pt; margin: 14pt 0 6pt; } h3 { font-size: 12pt; margin: 12pt 0 4pt; }
  table { border-collapse: collapse; width: 100%; } th, td { border-bottom: 0.5pt solid #ccc; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { font-weight: 600; } img { max-width: 100%; }
`;

const DOC_CSP = "default-src 'none'; script-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/**
 * Sanitised as a whole AFTER substitution, so no combination of template text and values can produce a tag
 * or attribute off the list.
 */
export function composeDocument(input: { ast: TemplateAst; css: string; data: Record<string, TemplateValue>; title: string }): string {
  checkTemplateCss(input.css);
  const body = sanitizeRich(renderTemplate(input.ast, input.data));
  return `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">` +
    `<title>${escapeHtml(input.title)}</title><style>${BASE_CSS}</style><style>${input.css}</style>` +
    `</head><body>${body}</body></html>`;
}
