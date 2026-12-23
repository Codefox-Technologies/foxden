import { parseSuiteTarget } from "@codefox/shared/contracts/suite-graph.ts";
import { frontmatterRows, pageLinkText } from "@/lib/editor/extensions";
import { CLOSED_LINK_WORDS, pageAddress } from "@/lib/links/href";
import { subtitleOf } from "./subtitle";

export function shownProperties(source: string, head: { title: string }, closed: ReadonlySet<string> = new Set()): Array<{ key: string; label: string; value: string }> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const subtitle = subtitleOf(source);
  return frontmatterRows(source)
    .filter(({ key, value }) => !(key === "title" && same(value, head.title)) && !(key === "subtitle" && subtitle !== null))
    .map(({ key, value }) => ({ key, label: propertyLabel(key), value: linkWords(value, closed) }));
}

/** A `[[link]]` as written, or the bare target one leaves in a sentence kept as text. */
const LINK = /\[\[([^[\]\n]+?)\]\]|\b(?:arctic|fennec|corsac):[a-z]+\/[A-Za-z0-9_-]+/g;
/** A markdown link, for its address. */
const MD_LINK = /\[[^\]\n]*\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/**
 * Each link is the writer's own words, never the record's title. A link to a page the reader may not open
 * (`closed`) says that, never the page's name.
 */
export function linkWords(text: string, closed: ReadonlySet<string> = new Set()): string {
  const said = closed.size ? text.replace(MD_LINK, (all, href: string) => (closed.has(pageAddress(href) ?? "") ? CLOSED_LINK_WORDS : all)) : text;
  return said.replace(LINK, (all, inner: string | undefined) => {
    const [target = "", ...shown] = (inner ?? all).split(/\\?\|/);
    if (closed.has(target.trim())) return CLOSED_LINK_WORDS;
    const record = parseSuiteTarget(target);
    if (shown.length) return shown.join("|");
    return record ? `linked ${record.type}` : pageLinkText(target, null);
  });
}

/** A frontmatter key as words: split at underscores, hyphens, dots and a lower-to-upper change, sentence case; a word in capitals keeps them. */
function propertyLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean);
  return words.map((w, i) => (w.length > 1 && w === w.toUpperCase() ? w : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join(" ") || key;
}
