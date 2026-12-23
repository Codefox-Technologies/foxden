import { parseDocument } from "htmlparser2";
import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { isComment, isTag, isText, type ChildNode } from "domhandler";
import { escapeHtml } from "@codefox/shared/email/html.ts";
import { HEAD } from "@/lib/brand/head";
import { HTML_LIMITS } from "./html-limits";
// A cycle with ./document: only functions and a type are read from it, at call time.
import { isSafeHref, isSafeImageSrc, MERGE_FIELDS, type MergeNode } from "./document";

/**
 * A person's pasted markup, rebuilt from a parse tree by an allowlist and written by its own serializer. Nothing of
 * the input string is copied through (modifying sanitized HTML voids the cleaning), and the renderer never edits the
 * string either.
 * What was wrong is kept, so cleaning its own output finds every fix again: an image with no alt text keeps no alt,
 * one whose address is refused keeps no address. `cleanHtml(cleanHtml(x).html).html` is `cleanHtml(x).html`.
 * Client-safe.
 */

export { HTML_LIMITS } from "./html-limits";

const KEEP = new Set(["p", "br", "hr", "div", "span", "strong", "b", "em", "i", "u", "s", "sup", "sub", "small", "a", "ul", "ol", "li", "h1", "h2", "h3", "h4", "blockquote", "img", "table", "thead", "tbody", "tfoot", "tr", "td", "th"]);
const VOID = new Set(["br", "hr", "img"]);
const DROP: Record<string, keyof HtmlRemoved | null> = {
  script: "scripts",
  noscript: "scripts",
  template: "scripts",
  style: "styleBlocks",
  link: "stylesheets",
  head: null,
  title: null,
  meta: null,
  base: null,
  iframe: "frames",
  frame: "frames",
  frameset: "frames",
  object: "embeds",
  embed: "embeds",
  applet: "embeds",
  form: "forms",
  input: "formFields",
  button: "formFields",
  select: "formFields",
  textarea: "formFields",
  option: "formFields",
  svg: "drawings",
  math: "drawings",
  canvas: "drawings",
  video: "media",
  audio: "media",
  source: "media",
  track: "media",
  picture: "media",
};
/** The frame of a whole document, not something the person chose, so unwrapped without a word. */
const FRAME = new Set(["html", "body", "center", "font", "main", "section", "article", "header", "footer", "nav", "address"]);

export interface HtmlRemoved {
  scripts: number;
  styleBlocks: number;
  stylesheets: number;
  forms: number;
  formFields: number;
  frames: number;
  embeds: number;
  drawings: number;
  media: number;
  comments: number;
  classes: number;
  ids: number;
  handlers: number;
  attributes: number;
  styles: number;
  hiding: number;
  tags: number;
  links: number;
  invisible: number;
}
const NONE: HtmlRemoved = { scripts: 0, styleBlocks: 0, stylesheets: 0, forms: 0, formFields: 0, frames: 0, embeds: 0, drawings: 0, media: 0, comments: 0, classes: 0, ids: 0, handlers: 0, attributes: 0, styles: 0, hiding: 0, tags: 0, links: 0, invisible: 0 };

/**
 * Comments, a document's frame, unwrapped tags, other attributes and styles that hide nothing are counted but not
 * named: nothing a reader saw is lost.
 */
const REMOVED_WORDS: Array<[keyof HtmlRemoved, string, string]> = [
  ["scripts", "a script", "scripts"],
  ["styleBlocks", "a style block", "style blocks"],
  ["stylesheets", "a linked stylesheet", "linked stylesheets"],
  ["classes", "a class name", "class names"],
  ["ids", "an id", "ids"],
  ["handlers", "an event handler", "event handlers"],
  ["forms", "a form", "forms"],
  ["formFields", "a form field", "form fields"],
  ["frames", "a frame", "frames"],
  ["embeds", "an embedded object", "embedded objects"],
  ["drawings", "a drawing (svg or canvas)", "drawings (svg or canvas)"],
  ["media", "a video or sound", "videos or sounds"],
  ["links", "a link that was not https, mailto or tel", "links that were not https, mailto or tel"],
  ["hiding", "a style that hides words", "styles that hide words"],
  ["invisible", "an invisible character", "invisible characters"],
];

export const HTML_WORDS = {
  noAlt: "Describe this picture in its alt text, for readers who never see it.",
  badSrc: `This picture's address is not one ${HEAD.name} keeps or https: upload it, or use an https address.`,
  dataSrc: "A picture written into the HTML (data:) is refused: upload it.",
  unknownField: (token: string) => `${token} is not a merge field ${HEAD.name} knows. The fields are {{first_name|there}}, {{last_name|...}}, {{company|...}}, {{email|...}} and {{attribute:<key>|...}}.`,
  noFallback: (token: string) => `${token} has no fallback. Write the words to use when a contact has none, as in {{first_name|there}}.`,
  attributeNotHeld: (key: string) => `A merge field names the attribute "${key}", which no contact has. Choose one your contacts hold.`,
  otherApp: (tag: string) => `${tag} is another app's merge tag: write {{first_name|there}}, or take it out.`,
  ownUnsubscribe: `This block has its own unsubscribe link. Every email carries ${HEAD.name}'s in its footer: take this one out.`,
  mismatch: (shown: string, host: string) => `A link shows ${shown} and opens ${host}. Make its words the address it opens, or words that are not an address.`,
  tooBig: `This HTML is more than a block can hold (at most ${HTML_LIMITS.elements.toLocaleString("en-GB")} elements, ${HTML_LIMITS.depth} deep and ${HTML_LIMITS.chars.toLocaleString("en-GB")} characters): shorten it or split it in two.`,
  takenOut: (named: string) => `Taken out: ${named}. Mail apps ignore or refuse them.`,
  decorative: "A picture has empty alt text, so it is marked decorative: if it carries meaning, describe it.",
  colours: "This block sets its own text or background colour. In a mail app's dark mode some colours are changed: check the Dark preview.",
  empty: "This block is empty, so it is left out of the email until it has something in it.",
  kept: "What is kept: tables, text, links, pictures and inline styles mail apps draw. Scripts, forms, style blocks and class names are taken out.",
} as const;

export interface HtmlProblem {
  level: "fix" | "advice";
  sentence: string;
}

export type HtmlMerge = MergeNode["attrs"];

export type HtmlNode =
  | { t: "el"; name: string; attrs: ReadonlyArray<readonly [string, string]>; kids: HtmlNode[] }
  | { t: "text"; s: string }
  | { t: "merge"; field: HtmlMerge; source: string };

export interface CleanedHtml {
  html: string;
  /** Each picture's alt text among them. */
  text: string;
  links: Array<{ href: string; words: string }>;
  removed: HtmlRemoved;
  problems: HtmlProblem[];
}

export interface CleanOptions {
  /** A merge field naming another is a fix. Unchecked when absent. */
  attributeKeys?: ReadonlySet<string>;
  contentWidth?: number;
}

const DEFAULT_WIDTH = 520;

export const MERGE_TOKEN = /\{\{([^{}]{0,200})\}\}/g;

const OTHER_APP_SOURCE = /\*\|[A-Za-z0-9_:-]{1,40}\|\*|%%[^%\n]{1,40}%%|\{%[^%]{0,120}%\}|\{\{\s*\.[^{}]{0,120}\}\}|\{\{\s*[a-z_]+\.[a-z_.]+\s*(?:\|[^{}]*)?\}\}|\{(?:contactfield|unsubscribe_text|unsubscribe_url|webview_url)[^{}]{0,80}\}/i;
const OTHER_APP = new RegExp(OTHER_APP_SOURCE.source, "gi");
const OTHER_APP_ONE = OTHER_APP_SOURCE;


export function readToken(inner: string): { field: HtmlMerge } | { error: "unknown" | "fallback" } {
  const bar = inner.indexOf("|");
  const name = (bar < 0 ? inner : inner.slice(0, bar)).trim();
  const fallback = bar < 0 ? null : inner.slice(bar + 1).trim();
  let field: HtmlMerge["field"];
  let key: string | undefined;
  // A booking link is a link of the reader's own, placed from the editor's merge menu: HTML and Markdown do not take
  // it.
  if (name !== "attribute" && name !== "booking_link" && Object.hasOwn(MERGE_FIELDS, name)) field = name as HtmlMerge["field"];
  else {
    const m = /^attribute\s*:\s*([A-Za-z0-9_.-]{1,60})$/.exec(name);
    if (!m) return { error: "unknown" };
    field = "attribute";
    key = m[1];
  }
  if (fallback === null || fallback.length === 0 || fallback.length > 80 || fallback.includes("|")) return { error: "fallback" };
  return { field: key ? { field, key, fallback } : { field, fallback } };
}

const tokenOf = (f: HtmlMerge): string => `{{${f.field === "attribute" ? `attribute:${f.key}` : f.field}|${f.fallback}}}`;

const COLOUR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\(\s*[0-9.%]+\s*,\s*[0-9.%]+\s*,\s*[0-9.%]+\s*(,\s*[0-9.]+\s*)?\)|[a-z]{3,20})$/i;
const LENGTH = /^(0|-?\d{1,4}(\.\d{1,3})?(px|em|rem|%|pt)|auto)$/i;
const PX = /^(0|\d{1,4}(\.\d{1,3})?px)$/i;
const BORDER_STYLE = /^(none|solid|dashed|dotted|double|groove|ridge|inset|outset)$/i;
const FONT_FAMILY = /^[a-z0-9 ,'"-]{1,200}$/i;

/** A box or a line it sets draws its words nowhere. */
const ZERO = /^-?0+(\.0+)?([a-z%]+)?$/i;
const someLength = (v: string) => LENGTH.test(v) && !ZERO.test(v);
const oneOf = (...words: string[]) => (v: string) => words.includes(v.toLowerCase());
/** A margin may never lift a block over the rows around it. */
const notNegative = (v: string) => LENGTH.test(v) && !v.startsWith("-");
const margins = (max: number) => (v: string) => {
  const parts = v.split(/\s+/);
  return parts.length >= 1 && parts.length <= max && parts.every(notNegative);
};
/** Letters drawn closer than about 2 pixels run into each other until the words are gone. */
function stretches(v: string): boolean {
  const m = /^(\d{1,4}(?:\.\d{1,3})?)(px|em|rem|pt|%)$/i.exec(v.trim());
  if (!m) return false;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  return unit === "px" ? n > 8 : unit === "pt" ? n > 6 : unit === "%" ? true : n > 0.5;
}
function crushes(v: string): boolean {
  const m = /^-(\d{1,4}(?:\.\d{1,3})?)(px|em|rem|pt|%)$/i.exec(v.trim());
  if (!m) return false;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  return unit === "px" ? n > 2 : unit === "pt" ? n > 1.5 : unit === "%" ? true : n > 0.15;
}
const lengths = (max: number) => (v: string) => {
  const parts = v.split(/\s+/);
  return parts.length >= 1 && parts.length <= max && parts.every((p) => LENGTH.test(p));
};
const border = (v: string) => {
  const parts = v.split(/\s+/);
  return parts.length <= 3 && parts.every((p) => LENGTH.test(p) || BORDER_STYLE.test(p) || COLOUR.test(p));
};
function fontSize(v: string): boolean {
  const m = /^(\d{1,3}(?:\.\d{1,2})?)(px|em|rem|%|pt)$/i.exec(v);
  if (!m) return false;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  if (unit === "px") return n >= 6 && n <= 48;
  if (unit === "pt") return n >= 5 && n <= 36;
  if (unit === "%") return n >= 50 && n <= 300;
  return n >= 0.5 && n <= 3;
}

const STYLE_RULES: Record<string, (v: string) => boolean> = {
  color: (v) => COLOUR.test(v),
  "background-color": (v) => COLOUR.test(v),
  background: (v) => COLOUR.test(v),
  "font-weight": oneOf("normal", "bold", "bolder", "lighter", "100", "200", "300", "400", "500", "600", "700", "800", "900"),
  "font-style": oneOf("normal", "italic", "oblique"),
  "font-size": fontSize,
  "font-family": (v) => FONT_FAMILY.test(v),
  "line-height": (v) => (/^(normal|\d{1,2}(\.\d{1,3})?)$/i.test(v) && !/^0(\.[0-4]\d*)?$/.test(v)) || someLength(v),
  // Never so tight the letters run together, nor so wide a word outgrows its column.
  "letter-spacing": (v) => v.toLowerCase() === "normal" || (LENGTH.test(v) && !crushes(v) && !stretches(v)),
  "text-align": oneOf("left", "right", "center", "justify"),
  "text-decoration": (v) => v.split(/\s+/).every((p) => /^(none|underline|overline|line-through|solid|dotted|dashed)$/i.test(p) || COLOUR.test(p)),
  "text-transform": oneOf("none", "uppercase", "lowercase", "capitalize"),
  "vertical-align": oneOf("top", "middle", "bottom", "baseline", "text-top", "text-bottom", "sub", "super"),
  // A line that never wraps can run as wide as its words: only the wrapping kinds are kept.
  "white-space": oneOf("normal", "pre-wrap", "pre-line"),
  "word-break": oneOf("normal", "break-all", "keep-all", "break-word"),
  direction: oneOf("ltr", "rtl"),
  padding: lengths(4),
  margin: margins(4),
  width: someLength,
  "max-width": someLength,
  "min-width": (v) => LENGTH.test(v),
  height: (v) => PX.test(v) && !ZERO.test(v),
  border,
  "border-collapse": oneOf("collapse", "separate"),
  "border-radius": lengths(4),
  "border-color": (v) => v.split(/\s+/).length <= 4 && v.split(/\s+/).every((p) => COLOUR.test(p)),
  "border-style": (v) => v.split(/\s+/).length <= 4 && v.split(/\s+/).every((p) => BORDER_STYLE.test(p)),
  "border-width": lengths(4),
};
for (const side of ["top", "right", "bottom", "left"]) {
  STYLE_RULES[`padding-${side}`] = lengths(1);
  STYLE_RULES[`margin-${side}`] = margins(1);
  STYLE_RULES[`border-${side}`] = border;
  STYLE_RULES[`border-${side}-color`] = (v) => COLOUR.test(v);
  STYLE_RULES[`border-${side}-style`] = (v) => BORDER_STYLE.test(v);
  STYLE_RULES[`border-${side}-width`] = lengths(1);
}
for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) STYLE_RULES[`border-${corner}-radius`] = lengths(2);

const REFUSED_VALUE = /url\(|expression\(|@|\\|\/\*|<|>|javascript:|!important|[{};]/i;
function hides(prop: string, value: string): boolean {
  if (prop === "display") return /none/i.test(value);
  if (prop === "visibility") return /hidden|collapse/i.test(value);
  if (prop === "opacity") return Number.parseFloat(value) < 0.1;
  if (prop === "font-size" || prop === "mso-hide" || prop === "clip" || prop === "clip-path") return true;
  if (["line-height", "width", "max-width", "height", "max-height"].includes(prop)) return ZERO.test(value);
  if (prop === "text-indent") return Number.parseFloat(value) <= -100;
  if (prop === "letter-spacing") return crushes(value);
  return false;
}
const COLOUR_PROPS = new Set(["color", "background-color", "background"]);

// After cleaning, nothing pasted can paint outside its own box onto another row (the unsubscribe link above all), and
// every word a check reads is a word a reader can see. So:
// - a box (padding, a border, a height) is kept only on an element whose box takes its own room: on an inline element
// it paints over the lines above and below;
// - lines are never set so tight that they run into each other;
// - a colour must be one the cleaner can read, never (nearly) transparent, and words must stand out from what is
// behind them. Too close, and the colour is dropped and counted as hiding.

/** Their padding and borders push their neighbours away. */
const BOXED = new Set(["p", "div", "h1", "h2", "h3", "h4", "blockquote", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "img", "hr"]);
/** Their content can never spill out of a height set on them. */
const HEIGHT_HOLDS = new Set(["img", "table", "tr", "td", "th"]);
const BOX_PROPS = /^(padding|border)(-|$)/;

type Rgba = readonly [number, number, number, number];
export interface Paint {
  fg: Rgba;
  bg: Rgba;
  /** False: the email's card. */
  pasted?: boolean;
}
/** A name the cleaner cannot read is a colour it does not keep. */
const NAMED: Record<string, Rgba> = Object.fromEntries([
  ...`
  aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4
  black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0
  chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff
  darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9
  darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000
  darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f
  darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969
  dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc
  ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080
  honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa
  lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff
  lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a
  lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de
  lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa
  mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee
  mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa
  mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23
  orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee
  palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6
  purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072
  sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd
  slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080
  thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5
  yellow:ffff00 yellowgreen:9acd32
`
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [name, hex] = pair.split(":") as [string, string];
      return [name, [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1] as Rgba];
    }),
  ["transparent", [0, 0, 0, 0] as Rgba],
]);
/** What a paste's words sit on when it sets nothing. */
export const CARD_PAINT: Paint = { fg: readColour(DEN.ink)!, bg: readColour(DEN.surface)! };
/** Words on the card must read here too (`palette.dark.surface` in `render.ts`). */
const DARK_CARD = readColour(DEN.ink)!;
/** WCAG's contrast ratio: words this close to what is behind them are not words a reader sees. */
export const MIN_CONTRAST = 1.5;

/** A colour the cleaner can read, or null for one it cannot (and so does not keep). */
export function readColour(v: string): Rgba | null {
  const s = v.trim().toLowerCase();
  if (Object.hasOwn(NAMED, s)) return NAMED[s]!;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join("") : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const fn = /^rgba?\(\s*([0-9.]+%?)\s*,\s*([0-9.]+%?)\s*,\s*([0-9.]+%?)\s*(?:,\s*([0-9.]+%?)\s*)?\)$/.exec(s);
  if (!fn) return null;
  const channel = (x: string) => Math.min(255, x.endsWith("%") ? (Number.parseFloat(x) * 255) / 100 : Number.parseFloat(x));
  const alpha = fn[4] === undefined ? 1 : Math.min(1, fn[4].endsWith("%") ? Number.parseFloat(fn[4]) / 100 : Number.parseFloat(fn[4]));
  return [channel(fn[1]!), channel(fn[2]!), channel(fn[3]!), alpha];
}

const hexOf = (c: Rgba): string => `#${[c[0], c[1], c[2]].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;
const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as unknown as Rgba;
const luminance = (c: Rgba) => {
  const [r, g, b] = [c[0], c[1], c[2]].map((x) => {
    const v = x / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export function contrast(fg: Rgba, bg: Rgba): number {
  const a = luminance(over(fg, bg));
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * A plain number is inherited as a share of each element's own type. A length is inherited as itself, so 10px under
 * 48px type would draw lines over each other.
 */
function lineHolds(v: string): boolean {
  const s = v.toLowerCase();
  if (s === "normal") return true;
  return /^\d{1,2}(\.\d{1,3})?$/.test(s) && Number(s) >= 0.8;
}
/** Then it hid words. */
function lineTight(v: string): boolean {
  const m = /^(\d{1,4}(?:\.\d{1,3})?)(px|pt|em|rem|%)?$/.exec(v.toLowerCase());
  if (!m) return false;
  const n = Number(m[1]);
  return m[2] === "px" ? n < 10 : m[2] === "pt" ? n < 8 : m[2] === "%" ? n < 80 : n < 0.8;
}

/** `paint` is what it inherits, `attrBg` a `bgcolor` it carries. */
/** Its sides only: null for one that is only top or bottom. `dropped` when a top or a bottom went. */
function inlineSides(prop: string, value: string): { kept: Array<[string, string]>; dropped: boolean } | null {
  if (prop === "border-radius") return { kept: [[prop, value]], dropped: false };
  if (/^(padding|border)-(left|right)(-|$)/.test(prop)) return { kept: [[prop, value]], dropped: false };
  if (/^(padding|border)-(top|bottom)(-|$)/.test(prop)) return null;
  if (prop === "padding") {
    const p = value.split(/\s+/);
    const [top, right, bottom, left] = p.length === 1 ? [p[0], p[0], p[0], p[0]] : p.length === 2 ? [p[0], p[1], p[0], p[1]] : p.length === 3 ? [p[0], p[1], p[2], p[1]] : p;
    const vertical = !ZERO.test(top!) || !ZERO.test(bottom!);
    return ZERO.test(right!) && ZERO.test(left!) ? (vertical ? null : { kept: [], dropped: false }) : { kept: [["padding", `0 ${right} 0 ${left}`]], dropped: vertical };
  }
  const all = /^border(-width|-style|-color)?$/.exec(prop);
  if (all) {
    const part = all[1] ?? "";
    const one = part && value.split(/\s+/).length > 1 ? null : value;
    if (one === null) return null;
    return { kept: [[`border-left${part}`, one], [`border-right${part}`, one]], dropped: true };
  }
  return null;
}

/** A paste 10,000px wide makes mail apps shrink the whole email, its footer too. */
function withinColumn(value: string, column: number): string | null {
  const m = /^(\d{1,4}(?:\.\d{1,3})?)(px|em|rem|pt|%)?$/i.exec(value);
  if (!m) return value;
  const n = Number(m[1]);
  const unit = (m[2] ?? "px").toLowerCase();
  if (unit === "px") return n > column ? `${column}px` : value;
  if (unit === "%") return n > 100 ? "100%" : value;
  if (unit === "pt") return (n * 4) / 3 > column ? `${column}px` : value;
  return n * 16 > column ? null : value;
}

function cleanStyle(raw: string, count: (hiding: boolean) => void, element = "div", paint: Paint = CARD_PAINT, attrBg: Rgba | null = null, column = DEFAULT_WIDTH): { style: string; colours: boolean; paint: Paint } {
  const kept: Array<[string, string]> = [];
  let colours = false;
  for (const declaration of raw.split(";")) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(":");
    const prop = colon < 0 ? "" : declaration.slice(0, colon).trim().toLowerCase();
    const value = colon < 0 ? "" : declaration.slice(colon + 1).trim().replace(/\s+/g, " ");
    const rule = /^[a-z-]{1,40}$/.test(prop) && Object.hasOwn(STYLE_RULES, prop) ? STYLE_RULES[prop] : undefined;
    if (!rule || !value || REFUSED_VALUE.test(value) || !rule(value)) {
      count(hides(prop, value));
      continue;
    }
    // On an inline element a box paints over the lines above and below without moving them: its top and bottom go, its
    // sides and corners take their own room and stay.
    if (BOX_PROPS.test(prop) && !BOXED.has(element)) {
      const sides = inlineSides(prop, value);
      if (sides === null) count(false);
      else {
        if (sides.dropped) count(false);
        kept.push(...sides.kept);
      }
      continue;
    }
    if (prop === "height" && !HEIGHT_HOLDS.has(element)) {
      count(true);
      continue;
    }
    if (prop === "line-height" && !lineHolds(value)) {
      count(lineTight(value));
      continue;
    }
    if (prop === "width" || prop === "min-width" || prop === "max-width") {
      const held = withinColumn(value, column);
      if (held === null) {
        count(false);
        continue;
      }
      kept.push([prop, held]);
      continue;
    }
    if (COLOUR_PROPS.has(prop)) {
      const c = readColour(value);
      if (!c) {
        count(false);
        continue;
      }
      // Words in a colour that is (nearly) not there hide.
      if (c[3] < 0.1) {
        count(prop === "color");
        continue;
      }
    }
    kept.push([prop, prop === "font-family" ? value.replace(/"/g, "'") : value]);
  }
  const own = (prop: string) => {
    const v = kept.find(([k]) => k === prop)?.[1];
    return v === undefined ? null : readColour(v);
  };
  const styleBg = own("background-color") ?? own("background");
  const bg = styleBg ? over(styleBg, paint.bg) : attrBg ? over(attrBg, paint.bg) : paint.bg;
  let fg = own("color") ?? paint.fg;
  // A colour too close to the ground goes (counted as hiding). A ground the inherited words cannot be read on keeps its
  // colour, and its words get the one of the card's ink and white that stands out.
  const grounded = Boolean(paint.pasted || styleBg || attrBg);
  // On its light face and its dark one: the dark scheme repaints the card and the words that inherit its colour, never
  // a colour the paste set.
  const unreadable = (c: Rgba) => contrast(c, bg) < MIN_CONTRAST || (!grounded && contrast(c, DARK_CARD) < MIN_CONTRAST);
  if (own("color") && unreadable(fg)) {
    for (let i = kept.length - 1; i >= 0; i--) if (kept[i]![0] === "color") kept.splice(i, 1);
    count(true);
    fg = paint.fg;
  }
  if (contrast(fg, bg) < MIN_CONTRAST) {
    fg = contrast(CARD_PAINT.bg, bg) >= contrast(CARD_PAINT.fg, bg) ? CARD_PAINT.bg : CARD_PAINT.fg;
    kept.push(["color", hexOf(fg)]);
  } else if ((styleBg || attrBg) && !kept.some(([k]) => k === "color")) {
    // The dark scheme does not repaint a ground the paste sets, so its words say the colour they are read in.
    kept.push(["color", hexOf(fg)]);
  }
  const pasted = grounded;
  // The renderer gives a link with no colour the email's link colour, never measured against this ground. Given a
  // colour, a link is underlined so it still reads as one.
  if (element === "a" && pasted && !kept.some(([k]) => k === "color")) {
    kept.push(["color", hexOf(fg)]);
    if (!kept.some(([k]) => k === "text-decoration")) kept.push(["text-decoration", "underline"]);
  }
  for (const [k] of kept) if (COLOUR_PROPS.has(k)) colours = true;
  return { style: kept.map(([k, v]) => `${k}:${v}`).join(";"), colours, paint: { fg, bg, pasted } };
}

const ALIGN = /^(left|center|right|justify)$/i;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const WHOLE = /^\d{1,4}$/;
const SIZE = /^(\d{1,4}|\d{1,3}%)$/;

interface Walk {
  removed: HtmlRemoved;
  width: number;
  colours: boolean;
  elements: number;
  deepest: number;
  fixes: Set<string>;
  keys?: ReadonlySet<string>;
  paint: Paint;
  childPaint?: Paint;
}

function otherAppIn(value: string, w: Walk): void {
  for (const [tag] of value.matchAll(OTHER_APP)) w.fixes.add(/unsub/i.test(tag) ? HTML_WORDS.ownUnsubscribe : HTML_WORDS.otherApp(tag));
}

function cleanAttrs(name: string, attribs: Record<string, string>, w: Walk): Array<[string, string]> | null {
  const out: Array<[string, string]> = [];
  const add = (k: string, v: string) => out.push([k, v]);
  const used = new Set<string>();
  const take = (k: string) => {
    used.add(k);
    return attribs[k];
  };
  // An `<a>` with no safe address is unwrapped, its words kept.
  if (name === "a") {
    const href = take("href")?.trim();
    if (href === undefined) return null;
    otherAppIn(href, w);
    if (/unsub/i.test(href)) w.fixes.add(HTML_WORDS.ownUnsubscribe);
    if (!isSafeHref(href) || href.includes("{{") || href.includes("}}")) {
      w.removed.links++;
      return null;
    }
    add("href", href);
  }
  if (name === "img") {
    const src = take("src")?.trim() ?? "";
    if (src && isSafeImageSrc(src)) add("src", src);
    else w.fixes.add(/^data:/i.test(src) ? HTML_WORDS.dataSrc : HTML_WORDS.badSrc);
    const alt = take("alt");
    if (alt !== undefined) add("alt", alt.slice(0, 300));
    else w.fixes.add(HTML_WORDS.noAlt);
    const width = take("width")?.trim();
    const height = take("height")?.trim();
    if (width && WHOLE.test(width)) {
      const wpx = Number(width);
      const capped = Math.min(wpx, w.width);
      add("width", String(capped));
      if (height && WHOLE.test(height)) add("height", String(capped === wpx ? Number(height) : Math.round((Number(height) * capped) / wpx)));
    } else if (height && WHOLE.test(height)) add("height", height);
  }
  if (name === "table") {
    const width = take("width")?.trim();
    if (width && SIZE.test(width)) add("width", width.endsWith("%") ? width : String(Math.min(Number(width), w.width)));
    for (const k of ["cellpadding", "cellspacing"]) {
      const v = take(k)?.trim();
      if (v && /^\d{1,2}$/.test(v)) add(k, v);
    }
    const b = take("border")?.trim();
    if (b && /^[0-4]$/.test(b)) add("border", b);
  }
  if (name === "td" || name === "th") {
    for (const k of ["width", "height"]) {
      const v = take(k)?.trim();
      if (v && SIZE.test(v)) add(k, v.endsWith("%") ? v : String(Math.min(Number(v), k === "width" ? w.width : 9999)));
    }
    for (const k of ["colspan", "rowspan"]) {
      const v = take(k)?.trim();
      if (v && /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= 20) add(k, v);
    }
    const valign = take("valign")?.trim().toLowerCase();
    if (valign && /^(top|middle|bottom|baseline)$/.test(valign)) add("valign", valign);
  }
  if (name === "table" || name === "td" || name === "th") {
    const bg = take("bgcolor")?.trim();
    if (bg && HEX.test(bg)) {
      add("bgcolor", bg.toLowerCase());
      w.colours = true;
    }
  }
  if (name === "table") {
    const role = take("role");
    if (role === "presentation") add("role", "presentation");
  }
  if (name === "ol") {
    const start = take("start")?.trim();
    if (start && /^\d{1,4}$/.test(start)) add("start", start);
  }
  const align = take("align")?.trim().toLowerCase();
  if (align && ALIGN.test(align)) add("align", align);
  const dir = take("dir")?.trim().toLowerCase();
  if (dir && /^(ltr|rtl|auto)$/.test(dir)) add("dir", dir);
  const title = take("title");
  if (title !== undefined && title.trim()) add("title", title.slice(0, 300));
  const rawStyle = take("style");
  let style = "";
  const bgAttr = out.find(([k]) => k === "bgcolor")?.[1];
  const cleaned = cleanStyle(rawStyle ?? "", (hiding) => (hiding ? w.removed.hiding++ : w.removed.styles++), name, w.paint, bgAttr ? readColour(bgAttr) : null, w.width);
  style = cleaned.style;
  if (cleaned.colours) w.colours = true;
  w.childPaint = cleaned.paint;
  if (name === "img") style = [style.split(";").filter((d) => d && !/^(max-width|height):/.test(d)).join(";"), "max-width:100%;height:auto"].filter(Boolean).join(";");
  if (style) add("style", style);
  for (const k of Object.keys(attribs)) {
    if (used.has(k)) continue;
    if (k === "class") w.removed.classes += Math.max(1, attribs[k]!.trim().split(/\s+/).filter(Boolean).length);
    else if (k === "id") w.removed.ids++;
    else if (/^on/i.test(k)) w.removed.handlers++;
    else if (!/^(xmlns|align|dir|title|style|width|height|src|alt|href)$/i.test(k)) w.removed.attributes++;
  }
  return out;
}

const INVISIBLE = /[\u200b\u200c\u200d\u2060\ufeff\u034f\u00ad]/g;

/** Anything in braces that is not a merge field of ours stays words, and is named. */
function wordsOf(raw: string, w: Walk): HtmlNode[] {
  const stripped = raw.replace(INVISIBLE, () => {
    w.removed.invisible++;
    return "";
  });
  const found: Array<{ at: number; sentence: string }> = [];
  for (const m of stripped.matchAll(OTHER_APP)) found.push({ at: m.index!, sentence: /unsub/i.test(m[0]) ? HTML_WORDS.ownUnsubscribe : HTML_WORDS.otherApp(m[0]) });
  const out: HtmlNode[] = [];
  let at = 0;
  for (const m of stripped.matchAll(MERGE_TOKEN)) {
    const read = readToken(m[1]!);
    if (!("field" in read)) {
      if (!OTHER_APP_ONE.test(m[0])) found.push({ at: m.index!, sentence: read.error === "unknown" ? HTML_WORDS.unknownField(m[0]) : HTML_WORDS.noFallback(m[0]) });
      continue;
    }
    if (read.field.field === "attribute" && w.keys && !w.keys.has(read.field.key!)) found.push({ at: m.index!, sentence: HTML_WORDS.attributeNotHeld(read.field.key!) });
    if (m.index! > at) out.push({ t: "text", s: stripped.slice(at, m.index) });
    out.push({ t: "merge", field: read.field, source: tokenOf(read.field) });
    at = m.index! + m[0].length;
  }
  if (at < stripped.length) out.push({ t: "text", s: stripped.slice(at) });
  const unsubscribe = /unsubscribe/i.exec(stripped);
  if (unsubscribe) found.push({ at: unsubscribe.index, sentence: HTML_WORDS.ownUnsubscribe });
  for (const f of found.sort((a, b) => a.at - b.at)) w.fixes.add(f.sentence);
  return out;
}

/** Without recursion: one as deep as the paste would overflow the stack. */
function textUnder(nodes: readonly ChildNode[], w: Walk): HtmlNode[] {
  const out: HtmlNode[] = [];
  const stack: ChildNode[] = [...nodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (isText(node)) {
      if (node.data) out.push(...wordsOf(node.data, w));
    } else if (isTag(node) && !Object.hasOwn(DROP, node.name.toLowerCase())) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
  }
  return out;
}

function walk(nodes: readonly ChildNode[], depth: number, inLink: boolean, w: Walk, nest = 0): HtmlNode[] {
  const out: HtmlNode[] = [];
  // Past the hard depth only the words go on, and the block is too big.
  if (nest >= HTML_LIMITS.hardDepth) {
    w.deepest = Math.max(w.deepest, HTML_LIMITS.depth + 1);
    return textUnder(nodes, w);
  }
  for (const node of nodes) {
    if (isText(node)) {
      if (node.data) out.push(...wordsOf(node.data, w));
      continue;
    }
    if (isComment(node)) {
      w.removed.comments++;
      continue;
    }
    if (!isTag(node)) continue;
    const name = node.name.toLowerCase();
    if (Object.hasOwn(DROP, name)) {
      const kind = DROP[name];
      if (kind) w.removed[kind]++;
      // Its style blocks and scripts are counted, nothing else in it.
      if (name === "head") {
        const inner: Walk = { ...w, removed: { ...NONE }, fixes: new Set() };
        walk(node.children, depth, inLink, inner, nest + 1);
        w.removed.styleBlocks += inner.removed.styleBlocks;
        w.removed.scripts += inner.removed.scripts;
        w.removed.stylesheets += inner.removed.stylesheets;
      }
      continue;
    }
    if (!KEEP.has(name) || depth >= HTML_LIMITS.hardDepth || (name === "a" && inLink)) {
      if (!FRAME.has(name) && name !== "a") w.removed.tags++;
      out.push(...walk(node.children, depth, inLink, w, nest + 1));
      continue;
    }
    const attrs = cleanAttrs(name, node.attribs, w);
    if (!attrs) {
      out.push(...walk(node.children, depth, inLink, w, nest + 1));
      continue;
    }
    w.elements++;
    w.deepest = Math.max(w.deepest, depth + 1);
    const outer = w.paint;
    w.paint = w.childPaint ?? outer;
    const el: HtmlNode = { t: "el", name, attrs, kids: VOID.has(name) ? [] : walk(node.children, depth + 1, inLink || name === "a", w, nest + 1) };
    w.paint = outer;
    if (name === "a") {
      // Words that are an address must be the address the link opens, as the suite's lint reads them.
      const href = attrs.find(([k]) => k === "href")![1];
      const shown = SHOWN.exec(linkWords(el.kids))?.slice(1).find(Boolean)?.toLowerCase();
      const host = hostOf(href);
      if (shown && host && shown !== host && !/^(mailto|tel):/i.test(href)) w.fixes.add(HTML_WORDS.mismatch(shown, host));
    }
    out.push(el);
  }
  return out;
}

/** Escaped, and never spelling what the lint reads as active content or a stylesheet. */
export const textOut = (s: string): string =>
  escapeHtml(s)
    .replace(/(javascript):/gi, "$1&#58;")
    .replace(/@(import)/gi, "&#64;$1");

/** Escaped, a brace never a merge field, and no "=" a lint could read as an event handler. */
const attrOut = (k: string, v: string): string => (k === "href" || k === "src" ? escapeHtml(v) : escapeHtml(v).replace(/\{/g, "&#123;").replace(/\}/g, "&#125;").replace(/=/g, "&#61;"));

export function openTag(name: string, attrs: ReadonlyArray<readonly [string, string]>, href?: (raw: string) => string, src?: (raw: string) => string): string {
  const parts = attrs.map(([k, v]) => `${k}="${k === "href" && href ? escapeHtml(href(v)) : k === "src" && src ? escapeHtml(src(v)) : attrOut(k, v)}"`);
  return `<${name}${parts.length ? ` ${parts.join(" ")}` : ""}>`;
}

function serialize(nodes: readonly HtmlNode[]): string {
  let s = "";
  for (const n of nodes) {
    if (n.t === "text") s += textOut(n.s);
    else if (n.t === "merge") s += textOut(n.source);
    else s += `${openTag(n.name, n.attrs)}${VOID.has(n.name) ? "" : `${serialize(n.kids)}</${n.name}>`}`;
  }
  return s;
}

const BLOCKISH = new Set(["p", "div", "h1", "h2", "h3", "h4", "blockquote", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "hr", "br"]);
const attrOf = (n: Extract<HtmlNode, { t: "el" }>, k: string): string | undefined => n.attrs.find(([key]) => key === k)?.[1];

export function linkWords(nodes: readonly HtmlNode[], merge: (f: HtmlMerge) => string = (f) => f.fallback): string {
  let s = "";
  for (const n of nodes) {
    if (n.t === "text") s += n.s;
    else if (n.t === "merge") s += merge(n.field);
    else if (n.name === "img") s += attrOf(n, "alt") ?? "";
    else s += `${BLOCKISH.has(n.name) ? " " : ""}${linkWords(n.kids, merge)}`;
  }
  return s.replace(/\s+/g, " ").trim();
}

export const isImageLink = (kids: readonly HtmlNode[]): boolean => {
  let picture = false;
  let words = false;
  const look = (nodes: readonly HtmlNode[]) => {
    for (const n of nodes) {
      if (n.t === "el" && n.name === "img") picture = true;
      else if (n.t === "el") look(n.kids);
      else if ((n.t === "text" && n.s.trim()) || n.t === "merge") words = true;
    }
  };
  look(kids);
  return picture && !words;
};

/** For the checks. `link` writes a link: by default its words. */
export function wordsText(nodes: readonly HtmlNode[], o: { merge: (f: HtmlMerge) => string; link?: (n: Extract<HtmlNode, { t: "el" }>) => string; alts?: boolean }): string {
  let s = "";
  for (const n of nodes) {
    if (n.t === "text") s += n.s.replace(/\s+/g, " ");
    else if (n.t === "merge") s += o.merge(n.field);
    else if (n.name === "br") s += "\n";
    else if (n.name === "hr") s += "\n----\n";
    else if (n.name === "img") s += o.alts !== false && attrOf(n, "alt") ? ` ${attrOf(n, "alt")} ` : "";
    else if (n.name === "a" && o.link) s += o.link(n);
    else if (n.name === "li") s += `\n- ${wordsText(n.kids, o).trim()}\n`;
    else if (n.name === "td" || n.name === "th") s += `${wordsText(n.kids, o).trim()}  `;
    else if (n.name === "tr") s += `\n${wordsText(n.kids, o).trim()}\n`;
    else if (BLOCKISH.has(n.name)) s += `\n${wordsText(n.kids, o)}\n`;
    else s += wordsText(n.kids, o);
  }
  return s;
}

export const tidyLines = (s: string): string =>
  s
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function cleanTree(input: string, width: number, keys?: ReadonlySet<string>): { nodes: HtmlNode[]; w: Walk } {
  const doc = parseDocument(input.slice(0, HTML_LIMITS.source), { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  const w: Walk = { removed: { ...NONE }, width, colours: false, elements: 0, deepest: 0, fixes: new Set(), paint: CARD_PAINT, ...(keys ? { keys } : {}) };
  return { nodes: walk(doc.children, 0, false, w), w };
}

const QUIET_WORDS: typeof REMOVED_WORDS = [
  ["comments", "a comment", "comments"],
  ["attributes", "an attribute", "attributes"],
  ["styles", "a style", "styles"],
  ["tags", "a tag (what was in it stays)", "tags (what was in them stays)"],
];
export const everythingRemoved = (r: HtmlRemoved): string => removedWords(r, [...REMOVED_WORDS, ...QUIET_WORDS]);

function removedWords(r: HtmlRemoved, words = REMOVED_WORDS): string {
  const named = words.filter(([k]) => r[k] > 0).map(([k, one, many]) => (r[k] === 1 ? one : `${r[k]} ${many}`));
  if (named.length <= 1) return named.join("");
  return `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
}

/** As the suite's lint reads a link's words (`html.link-mismatch`). */
const SHOWN = /^(?:https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)|(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+)|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=\/))(?:[/:?#]\S*)?$/i;
const hostOf = (href: string): string | null => {
  try {
    return new URL(href).hostname.toLowerCase();
  } catch {
    return null;
  }
};

function readTree(nodes: readonly HtmlNode[], first: Walk, last: Walk, html: string): Omit<CleanedHtml, "html" | "removed"> {
  const fixes = new Set(first.fixes);
  const advice = new Set<string>();
  const links: CleanedHtml["links"] = [];
  let pictures = 0;
  let decorative = false;
  const visit = (list: readonly HtmlNode[]) => {
    for (const n of list) {
      if (n.t !== "el") continue;
      if (n.name === "img") {
        pictures++;
        if (attrOf(n, "alt") !== undefined && !attrOf(n, "alt")!.trim()) decorative = true;
      }
      if (n.name === "a") links.push({ href: attrOf(n, "href")!, words: linkWords(n.kids) });
      visit(n.kids);
    }
  };
  visit(nodes);
  const text = tidyLines(wordsText(nodes, { merge: (f) => tokenOf(f) }));
  if (last.elements > HTML_LIMITS.elements || last.deepest > HTML_LIMITS.depth || html.length > HTML_LIMITS.chars) fixes.add(HTML_WORDS.tooBig);
  const named = removedWords(first.removed);
  if (named) advice.add(HTML_WORDS.takenOut(named));
  if (decorative) advice.add(HTML_WORDS.decorative);
  if (first.colours) advice.add(HTML_WORDS.colours);
  if (!text.trim() && pictures === 0) advice.add(HTML_WORDS.empty);
  return {
    text,
    links: links.slice(0, 200),
    problems: [...[...fixes].map((sentence) => ({ level: "fix" as const, sentence })), ...[...advice].map((sentence) => ({ level: "advice" as const, sentence }))],
  };
}

export function cleanHtml(input: string, opts: CleanOptions = {}): CleanedHtml {
  const width = opts.contentWidth ?? DEFAULT_WIDTH;
  const first = cleanTree(input, width, opts.attributeKeys);
  // What the parser makes of the written tree can differ from it (a list item opened inside another closes it): written
  // and read again until it stands still.
  let last = first;
  let html = serialize(first.nodes).trim();
  for (let i = 0; i < 4; i++) {
    const again = cleanTree(html, width);
    const written = serialize(again.nodes).trim();
    last = again;
    if (written === html) break;
    html = written;
  }
  return { html, removed: first.w.removed, ...readTree(last.nodes, first.w, last.w, html) };
}

export interface CompiledHtml {
  nodes: HtmlNode[];
}

const CACHE = new Map<string, CompiledHtml>();
const CACHE_SIZE = 200;

/**
 * Cleaned again (never trusted as stored), and cached per process by the string and the column's width, so a send's
 * thousands of copies parse it once.
 */
export function compileHtml(html: string, contentWidth: number = DEFAULT_WIDTH): CompiledHtml {
  const key = `${contentWidth}\u0000${html}`;
  const hit = CACHE.get(key);
  if (hit) {
    CACHE.delete(key);
    CACHE.set(key, hit);
    return hit;
  }
  const compiled = { nodes: cleanTree(html, contentWidth).nodes };
  CACHE.set(key, compiled);
  if (CACHE.size > CACHE_SIZE) CACHE.delete(CACHE.keys().next().value!);
  return compiled;
}

export function htmlDraws(nodes: readonly HtmlNode[]): boolean {
  return nodes.some((n) => (n.t === "text" ? n.s.trim().length > 0 : n.t === "merge" ? true : (n.name === "img" && attrOf(n, "src") !== undefined) || n.name === "hr" || htmlDraws(n.kids)));
}

export interface DrawHtml {
  merge: (f: HtmlMerge) => string;
  /** The tracking hook writes this reader's copy. */
  href: (raw: string, words: string, image: boolean) => string;
  /** A picture Growth keeps made absolute. */
  src: (raw: string) => string;
  linkColour?: string;
}

function linkAttrs(attrs: ReadonlyArray<readonly [string, string]>, colour: string | undefined): ReadonlyArray<readonly [string, string]> {
  const style = attrs.find(([k]) => k === "style")?.[1] ?? "";
  if (!colour || /(^|;)color:/.test(style)) return attrs;
  const rest = attrs.filter(([k]) => k !== "style");
  return [...rest, ["class", "gw-link"], ["style", [`color:${colour}`, style || "text-decoration:underline"].join(";")]];
}

/** Merge values are escaped into text positions. */
export function drawHtml(nodes: readonly HtmlNode[], d: DrawHtml): string {
  let s = "";
  for (const n of nodes) {
    if (n.t === "text") s += textOut(n.s);
    else if (n.t === "merge") s += textOut(d.merge(n.field));
    else if (n.name === "img" && attrOf(n, "src") === undefined) continue;
    else if (n.name === "a") {
      const words = linkWords(n.kids, d.merge);
      const image = isImageLink(n.kids);
      s += `${openTag("a", image ? n.attrs : linkAttrs(n.attrs, d.linkColour), (raw) => d.href(raw, words, image), d.src)}${drawHtml(n.kids, d)}</a>`;
    } else s += `${openTag(n.name, n.attrs, undefined, d.src)}${VOID.has(n.name) ? "" : `${drawHtml(n.kids, d)}</${n.name}>`}`;
  }
  return s;
}

export function drawText(nodes: readonly HtmlNode[], d: Omit<DrawHtml, "src"> & { shown: (href: string) => string }): string {
  return tidyLines(
    wordsText(nodes, {
      merge: d.merge,
      // As an image block does; a linked one is its alt and address.
      alts: false,
      link: (n) => {
        const words = linkWords(n.kids, d.merge);
        const shown = d.shown(d.href(attrOf(n, "href")!, words, isImageLink(n.kids)));
        return words && words !== shown ? ` ${words} (${shown}) ` : ` ${shown} `;
      },
    }),
  );
}
