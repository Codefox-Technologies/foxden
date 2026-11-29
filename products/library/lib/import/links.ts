/**
 * Relative links in a folder import (design §7.3, Appendix A.3): a repository's docs link to each
 * other by path (`[warm openers](09-hot-five-warm-openers.md)`), which means nothing once the files
 * are pages. Each import rewrites such a link, in every version it writes that holds it, as Library's
 * own `[[Title|text]]` (`[[space-slug:Title|text]]` into another space, `[[Title#Heading|text]]` with
 * its anchor's heading; plain `[[Title]]` when its text only said where the file is), when the file
 * it names is one the same import brings in. The link is then an
 * edge with its sentence and heading, a backlink, a step in `related`, and opens its page.
 *
 * Why titles and not paths, as a mirror keeps them (`lib/links/paths.ts`): an imported page is
 * Library's from then on. People rename it and move it, and its path in git stops meaning anything the
 * day it does; a `[[Title]]` link is kept right by every rename (§7.3: the links are rewritten, and
 * the old title stays an alias), reads as what it names to a person or an agent reading the markdown,
 * is what agents are told to write (`lib/mcp/server.ts`), and travels in an export as Obsidian's link
 * does. A mirror is git's read-only copy, its paths still true, so it keeps them.
 *
 * A link stays as it was written, and the import's report lists it with why, when:
 * - the file it names is not in the import (outside the folder, routed to git, Fennec or retirement,
 *   or no file at all), or is a folder;
 * - its page would be in another space than the link's that is not open to the whole organisation:
 *   the title would tell the linking page's readers what a page they cannot read is called (§7.5,
 *   the rule `lib/links/rename.ts` keeps for the same reason);
 * - another page in the space it goes to has that title and would be found first (links name the
 *   oldest page with a title), so `[[Title]]` would name the wrong page;
 * - its title or text cannot be written between `[[` and `]]`.
 *
 * Pure: the importer decides what each path names (`answer`); this writes what follows from that.
 */
import { linkable, rewritePathLinks, type ParsedLink } from "@/lib/links/parse";

/** The page a path names, as the importer plans it: in the linking page's own space (`space: null`) or another, by slug. */
export interface LinkTarget {
  space: string | null;
  title: string;
  /** Its headings, so an anchor (`#the-five`, as git hosts write a heading) finds the heading it names. */
  headings: readonly string[];
}

/** What an importer answers for a path: the page, or why the link stays as it is. */
export type LinkAnswer = LinkTarget | { left: string };

/** A link an import left as written. */
export interface LeftLink {
  /** The file it is written in, as the import names files. */
  from: string;
  /** As written. */
  target: string;
  reason: string;
}

/** One destination's links, in an import's report. */
export interface LinkCounts {
  /** In each file's latest version: links that now name a page this import brings in. */
  resolved: number;
  /** Links this run rewrote, in every version it wrote (none, on a run that writes nothing). */
  rewritten: number;
  /** In each file's latest version: links left as written, each listed in `left` with why. */
  external: number;
  left: LeftLink[];
}

export const noLinks = (): LinkCounts => ({ resolved: 0, rewritten: 0, external: 0, left: [] });

/** A heading's anchor as GitHub writes it: lower case, punctuation dropped, spaces as hyphens. */
export const anchorOf = (heading: string): string =>
  heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

/** What may stand between `[[` and `]]` as a label or a heading: no brackets, bar or line break. */
const writable = (s: string) => !/[[\]|\n]/.test(s);

/** The heading an anchor names among `headings`, by GitHub's anchor or by its words; else the anchor as written. */
function headingFor(anchor: string, headings: readonly string[]): string {
  const want = anchor.toLowerCase();
  const hit = headings.find((h) => anchorOf(h) === want || h.trim().toLowerCase() === want);
  return hit && writable(hit) ? hit.trim() : anchor;
}

/**
 * Whether a link's text only says where its file is (`[01-founders.md](01-founders.md)`,
 * `[../Cold-openers/](../Cold-openers/README.md)`): its path, its file's name, its folder or the
 * folder's name, which mean nothing once the file is a page. Such a link shows its page's title.
 */
export function namesOnlyTheFile(text: string, link: Pick<ParsedLink, "target" | "path">): boolean {
  const shown = text.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!shown) return true;
  const path = link.path ?? "";
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return [link.target, path, path.split("/").pop(), dir, dir.split("/").pop()].some((n) => n && n.replace(/^\.\//, "").replace(/\/+$/, "") === shown);
}

/**
 * One version's markdown with its relative links rewritten as `answer` says. Answers the text (as it
 * was when nothing changed), how many links it rewrote, and each it left with why.
 */
export function importLinks(markdown: string, answer: (link: ParsedLink) => LinkAnswer): { markdown: string; rewritten: number; left: Array<{ target: string; reason: string }> } {
  let rewritten = 0;
  const left: Array<{ target: string; reason: string }> = [];
  const out = rewritePathLinks(markdown, (link, text) => {
    const a = answer(link);
    const leave = (reason: string) => {
      left.push({ target: link.target, reason });
      return null;
    };
    if ("left" in a) return leave(a.left);
    if (!linkable(a.title)) return leave(`its page's title, ${a.title}, cannot be written as a [[link]]`);
    const label = namesOnlyTheFile(text, link) || text.trim() === a.title ? null : text;
    if (label !== null && !writable(label)) return leave("its text holds a bracket, a bar or a line break, which a [[link]] cannot");
    const heading = link.anchor ? headingFor(link.anchor, a.headings) : null;
    if (heading !== null && !writable(heading)) return leave("its anchor holds a bracket, a bar or a line break, which a [[link]] cannot");
    rewritten++;
    return { target: `${a.space ? `${a.space}:` : ""}${a.title}${heading ? `#${heading}` : ""}`, label };
  });
  return { markdown: out ?? markdown, rewritten, left };
}

/**
 * The pages each space would hold after an import, by title, for telling which page a `[[Title]]`
 * names: the oldest with that title, as links resolve (`lib/links/write.ts`). That is why an imported
 * doc and the folder page made for it (a folder's README titled as its folder) can share a title: the
 * doc is as old as its first commit, the folder only as old as the import.
 */
export class SpaceTitles {
  private readonly pages = new Map<string, Array<{ who: string; at: number }>>();

  /** A page in `space`: `who` names it to the importer (its import key, or its id), `at` is when it was made. */
  add(space: string, title: string, who: string, at: Date): void {
    const k = `${space}\n${title.toLowerCase()}`;
    this.pages.set(k, [...(this.pages.get(k) ?? []), { who, at: at.getTime() }]);
  }

  /** The pages a `[[Title]]` in `space` would find before (or as well as) `who`: older, or made at the same moment. */
  rivals(space: string, title: string, who: string): number {
    const all = this.pages.get(`${space}\n${title.toLowerCase()}`) ?? [];
    const own = all.find((p) => p.who === who);
    return own ? all.filter((p) => p.who !== who && p.at <= own.at).length : all.length;
  }
}
