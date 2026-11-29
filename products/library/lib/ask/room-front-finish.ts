/**
 * What is done to a front page the model wrote before it is saved (./room-front.ts asks for it; production:
 * a room with no items came back with "[Document title]" and "[Short description of the document]" three
 * times, a heading that read "Welcome, there" with an em dash after it, and a page drawn several hundred pixels
 * taller than what it said). The request forbids each of these; a model does not always do as it is asked, so the
 * page is read (parse5, as the save reads it) and put right, or refused, here:
 *
 * - **A placeholder never reaches the page.** Text in square brackets that the room did not give (a title of its own
 *   may hold brackets) is a blank the model left: the block it stands in is taken out, then whatever that leaves
 *   hollow (a card with nothing in it, a list of none, a part that is now only its heading). A page with nothing left
 *   to say, or a blank that could not be taken out, is refused in words and nothing is saved.
 * - **No em dash and no en dash is kept** (the house writing rule): each becomes a comma, or a hyphen between figures.
 * - **A reader with no name is not called "there".** The room fills `data-reader-field` for each reader at view
 *   (lib/artifacts/runtime.ts) and hands over nothing for a field it does not know, so the element's own words stand.
 *   A name's element is therefore saved empty, and the comma or space before it moves into its `data-before`, which
 *   one line of CSS draws only when the name is there: "Welcome, Ana" for Ana, "Welcome" for a reader nobody named.
 * - **The logo is the brand's own bytes or nothing.** The page asks for it with `<img data-brand-logo>`; it is filled
 *   with the logo the room wears, as a data URL (the frame loads nothing from anywhere), or taken out where the room
 *   has none to give.
 * - **A link leads somewhere.** `data-room-item` names one of the room's items by its title (lib/rooms/elements.ts);
 *   one that names nothing the room holds is taken off, so no card is left that does nothing when pressed.
 * - **The page is as tall as what it says.** Its frame follows its content's height, so a rule that sizes html or
 *   body by the window (`min-height: 100vh`) holds the frame open over blank space: those declarations are dropped.
 *
 * Pure: no database, no network. `finishDesign` is all of it.
 */
import { serialize } from "parse5";
import { resolveItem } from "@/lib/rooms/elements";
import { attr, isElement, isText, parseDocument, rawText, removeAttr, setAttr, textOf, walk, type Element, type Node, type ParentNode } from "@/lib/artifacts/parse";

export interface FinishInput {
  /** Every word the room gave the model (its name, titles, lines, message, the brief): brackets found there are the room's own. */
  given: string;
  /** The logo the room wears, as a data URL, or null for none. */
  logo: string | null;
  /** The titles of the room's items: a `data-room-item` that names none of them is no link, and is taken off. */
  items?: readonly string[];
}

export type Finished = { ok: true; html: string; /** How many blocks were taken out for holding a blank. */ stripped: number } | { ok: false; message: string };

/** Said when the page was mostly blanks, or one could not be taken out. */
export const DESIGN_LEFT_BLANKS = "The AI left blanks in the page where it had nothing to say, so nothing was saved. Try again, or add pages and a welcome message to the room first so it has more to write from.";

/** A blank the model left for a person to fill: words in square brackets, as "[Document title]". A figure or a mark ("[1]", "[x]") is not one. */
const BLANK = /\[\s*[A-Za-z][^[\]<>\n]{1,80}\]/g;

/** The blanks in `text` that the room did not itself give. */
export function blanksIn(text: string, given: string): string[] {
  return (text.match(BLANK) ?? []).filter((b) => !given.includes(b));
}

/** Em and en dashes out: a comma for one between words, a hyphen for one between figures. */
export function undashed(text: string): string {
  return text
    .replace(/(\d)\s*[\u2012\u2013]\s*(?=\d)/g, "$1-")
    .replace(/\s*[\u2012\u2013\u2014\u2015]\s*/g, ", ")
    .replace(/, (?=[,.;:!?])/g, "");
}

const INLINE = new Set(["span", "a", "strong", "em", "b", "i", "u", "small", "code", "mark", "abbr", "cite", "q", "sub", "sup", "time", "label"]);
const MEDIA = new Set(["img", "svg", "video", "audio", "canvas", "picture", "iframe", "object", "input", "button", "hr"]);
const UNSEEN = new Set(["script", "style", "template", "noscript", "head", "title"]);
const NAME_FIELDS = new Set(["first_name", "last_name", "name"]);
const SUBHEADS = new Set(["h2", "h3", "h4", "h5", "h6"]);

const parentOf = (n: Node): ParentNode | null => ("parentNode" in n ? (n.parentNode as ParentNode | null) : null);

function detach(n: Node): void {
  const parent = parentOf(n);
  if (!parent) return;
  const at = parent.childNodes.indexOf(n as (typeof parent.childNodes)[number]);
  if (at >= 0) parent.childNodes.splice(at, 1);
}

/** Whether a node is still in the page: one taken out keeps its `parentNode`, so the parent is asked. */
function attached(n: Node): boolean {
  for (let at: Node = n; ; ) {
    const parent = parentOf(at);
    if (!parent) return at.nodeName === "#document";
    if (!parent.childNodes.includes(at as (typeof parent.childNodes)[number])) return false;
    at = parent as Node;
  }
}

/** Whether an element still shows something of its own: words outside a sub-heading, or a picture or control. */
function hollow(el: Element): boolean {
  let shows = false;
  const look = (node: ParentNode, underHeading: boolean) => {
    for (const child of node.childNodes) {
      if (shows) return;
      if (isText(child)) {
        if (!underHeading && child.value.trim()) shows = true;
      } else if (isElement(child) && !UNSEEN.has(child.tagName)) {
        if (MEDIA.has(child.tagName) || attr(child, "data-reader-field") !== null || attr(child, "data-room-items") !== null || attr(child, "data-room-ask") !== null) shows = true;
        else look(child, underHeading || SUBHEADS.has(child.tagName));
      }
    }
  };
  look(el, false);
  return !shows;
}

/** Takes an element out, then every ancestor short of the body that it leaves with nothing to show. */
function takeOut(el: Element): void {
  let parent = parentOf(el);
  detach(el);
  while (parent && isElement(parent as Node) && !["body", "html", "main"].includes((parent as Element).tagName) && hollow(parent as Element)) {
    const up = parentOf(parent as Node);
    detach(parent as Node);
    parent = up;
  }
}

/** Every text node a reader sees under `root`, in document order. */
function seenText(root: ParentNode): Array<{ node: Extract<Node, { value: string }>; within: Element | null }> {
  const out: Array<{ node: Extract<Node, { value: string }>; within: Element | null }> = [];
  const visit = (node: ParentNode, within: Element | null) => {
    for (const child of node.childNodes) {
      if (isText(child)) out.push({ node: child, within });
      else if (isElement(child) && !UNSEEN.has(child.tagName)) visit(child, child);
    }
  };
  visit(root, null);
  return out;
}

/** The block a piece of text stands in: its nearest ancestor that is not an inline run. */
function blockOf(el: Element | null): Element | null {
  let at: Element | null = el;
  while (at && INLINE.has(at.tagName)) {
    const up = parentOf(at);
    at = up && isElement(up as Node) ? (up as Element) : null;
  }
  return at && !["body", "html"].includes(at.tagName) ? at : null;
}

/** A declaration that sizes the document by the window, which a frame as tall as its content cannot honour. */
const WINDOW_SIZED = /^\s*(?:min-)?height\s*:\s*(?:100(?:d|s|l)?vh|100%)\s*(?:!important\s*)?$/i;

/** A stylesheet with `html` and `body` no longer sized by the window; every other rule is left as written. */
export function unsizedByWindow(css: string): string {
  return css.replace(/(^|[}\s,])((?:html|body|:root)(?:\s*,\s*(?:html|body|:root))*\s*)\{([^{}]*)\}/gi, (_rule, lead: string, selector: string, body: string) => {
    return `${lead}${selector}{${body.split(";").filter((d) => !WINDOW_SIZED.test(d)).join(";")}}`;
  });
}

const BEFORE_RULE = "[data-reader-field][data-before]:not(:empty)::before{content:attr(data-before)}";

/**
 * The page as it may be saved, or why not. Order matters: blanks go first (a blank inside a greeting takes the
 * greeting with it, which the last check then refuses), then the words are put right, then the page's own parts.
 */
export function finishDesign(html: string, input: FinishInput): Finished {
  const doc = parseDocument(html);
  let body: Element | null = null;
  let head: Element | null = null;
  walk(doc, (el) => {
    if (el.tagName === "body") body = el;
    if (el.tagName === "head") head = el;
  });
  if (!body) return { ok: false, message: DESIGN_LEFT_BLANKS };
  const page = body as Element;

  // Blanks: the block each stands in, and what that leaves hollow.
  let stripped = 0;
  for (const { node, within } of seenText(page)) {
    if (!attached(node) || !blanksIn(node.value, input.given).length) continue;
    const block = blockOf(within);
    if (!block) {
      for (const blank of blanksIn(node.value, input.given)) node.value = node.value.replace(blank, "");
      continue;
    }
    takeOut(block);
    stripped++;
  }
  // A part taken out of the tree is no longer under the body: read again from it.
  if (blanksIn(textOf(page), input.given).length || !textOf(page)) return { ok: false, message: DESIGN_LEFT_BLANKS };

  // Dashes, in what is read and in what is read aloud.
  walk(doc, (el) => {
    if (el.tagName === "script" || el.tagName === "style") return false;
    for (const name of ["alt", "title", "aria-label", "content"]) {
      const value = attr(el, name);
      if (value !== null && /[\u2012-\u2015]/.test(value)) setAttr(el, name, undashed(value));
    }
    for (const child of el.childNodes) if (isText(child) && /[\u2012-\u2015]/.test(child.value)) child.value = undashed(child.value);
  });

  // A name's element is saved empty, with what led up to it drawn only when the name is there.
  walk(page, (el) => {
    const field = attr(el, "data-reader-field");
    if (field === null || !NAME_FIELDS.has(field)) return;
    el.childNodes = [];
    if (attr(el, "data-before") !== null) return;
    const parent = parentOf(el);
    const at = parent ? parent.childNodes.indexOf(el) : -1;
    const before = at > 0 ? parent!.childNodes[at - 1] : null;
    if (!before || !isText(before)) return;
    const lead = /[,;:]?\s+$|[,;:]$/.exec(before.value);
    if (!lead) return;
    before.value = before.value.slice(0, lead.index);
    setAttr(el, "data-before", lead[0].replace(/\s+/g, " "));
  });

  // A link to an item the room does not hold would be a button that does nothing: the mark comes off, its words stay.
  if (input.items) {
    const known = input.items.map((title) => ({ key: title, title }));
    walk(page, (el) => {
      const named = attr(el, "data-room-item");
      if (named !== null && !resolveItem(known, named)) removeAttr(el, "data-room-item");
    });
  }

  // The logo: the brand's own bytes, or no picture at all.
  const logos: Element[] = [];
  walk(page, (el) => {
    if (attr(el, "data-brand-logo") !== null) logos.push(el);
  });
  for (const el of logos) {
    if (input.logo && el.tagName === "img") {
      setAttr(el, "src", input.logo);
      removeAttr(el, "srcset");
    } else takeOut(el);
  }

  // The stylesheet: nothing sized by the window, and the one rule that draws a name's lead.
  const styles: Element[] = [];
  walk(doc, (el) => {
    if (el.tagName === "style") styles.push(el);
  });
  for (const style of styles) {
    const css = unsizedByWindow(rawText(style));
    style.childNodes = style.childNodes.filter((c) => !isText(c));
    if (css) style.childNodes.push({ nodeName: "#text", value: css, parentNode: style } as unknown as (typeof style.childNodes)[number]);
  }
  const first = styles[0];
  if (first) {
    const text = first.childNodes.find(isText);
    if (text && !text.value.includes(BEFORE_RULE)) text.value = `${text.value}\n${BEFORE_RULE}\n`;
    else if (!text) first.childNodes.push({ nodeName: "#text", value: BEFORE_RULE, parentNode: first } as unknown as (typeof first.childNodes)[number]);
  } else {
    const holder = (head ?? page) as Element;
    const style = { nodeName: "style", tagName: "style", attrs: [], namespaceURI: "http://www.w3.org/1999/xhtml", childNodes: [], parentNode: holder } as unknown as Element;
    style.childNodes.push({ nodeName: "#text", value: BEFORE_RULE, parentNode: style } as unknown as (typeof style.childNodes)[number]);
    holder.childNodes.push(style);
  }

  return { ok: true, html: serialize(doc), stripped };
}
