import { hasChildren, isTag, isText, type AnyNode } from "domhandler";
import { parseDocument } from "htmlparser2";
import { tokens } from "@/packages/brand/react/text-diff";

/**
 * A page's visible text: script, style, svg, noscript, template, the head and comments never count. Each block is a
 * line of its own, lines apart by a blank line.
 */

/**
 * The deepest a page's elements may nest: past it the page is not read, so the text's walk is bounded whatever a site
 * sends.
 */
const MAX_DEPTH = 256;

/** A read's failure, never a crash. */
export class PageUnreadable extends Error {}

/** Without recursion. */
function deeperThan(nodes: readonly AnyNode[], max: number): boolean {
  const stack: Array<[AnyNode, number]> = nodes.map((n) => [n, 1]);
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (depth > max) return true;
    if (hasChildren(node)) for (const child of node.children) stack.push([child, depth + 1]);
  }
  return false;
}

const DROPPED = new Set(["script", "style", "svg", "noscript", "template", "head", "iframe", "object", "canvas", "math"]);
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "dd", "details", "dialog", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol",
  "p", "pre", "section", "summary", "table", "tbody", "thead", "tfoot", "tr", "ul", "option", "body", "html",
]);
/** Apart by a space, on the row's one line. */
const CELLS = new Set(["td", "th"]);

function linesOf(nodes: readonly AnyNode[]): string[] {
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    // A NUL is no character of a page's text (and a database text column refuses one).
    const folded = line.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
    if (folded) lines.push(folded);
    line = "";
  };
  const walk = (node: AnyNode) => {
    if (isText(node)) {
      line += node.data;
      return;
    }
    if (!isTag(node)) return;
    const name = node.name.toLowerCase();
    if (DROPPED.has(name)) return;
    const block = BLOCKS.has(name);
    if (block) flush();
    if (CELLS.has(name)) line += " ";
    for (const child of node.children) walk(child);
    if (CELLS.has(name)) line += " ";
    if (block) flush();
  };
  for (const node of nodes) walk(node);
  flush();
  return lines;
}

const wordCount = (text: string): number => tokens(text).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;

/** Throws `PageUnreadable` for a page nested deeper than `MAX_DEPTH`. */
export function extractText(html: string): { text: string; words: number } {
  const doc = parseDocument(html, { decodeEntities: true });
  if (deeperThan(doc.children, MAX_DEPTH)) throw new PageUnreadable(`The page is nested more than ${MAX_DEPTH} levels deep, so it is not read.`);
  const text = linesOf(doc.children).join("\n\n");
  return { text, words: wordCount(text) };
}
