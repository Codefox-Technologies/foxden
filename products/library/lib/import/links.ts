/**
 * A folder import rewrites a link by path as `[[Title|text]]`, when the file it names is one the import
 * brings in. Titles, not paths as a mirror keeps (lib/links/paths.ts): an imported page is Library's from
 * then on, and every rename keeps such a link right.
 * A link stays as written, and the report says why, when:
 * - the file is not in the import, or is a folder;
 * - its page would be in another space that is not open to the whole organisation: the title would tell
 * readers what a page they cannot read is called;
 * - an older page in that space has the same title, so `[[Title]]` would name the wrong one;
 * - its title or text cannot be written between `[[` and `]]`.
 */
import { linkable, rewritePathLinks, type ParsedLink } from "@/lib/links/parse";

/** The page a path names, as the importer plans it: in the linking page's own space (`space: null`) or another, by slug. */
interface LinkTarget {
  space: string | null;
  title: string;
  /** Its headings, so an anchor (`#the-five`, as git hosts write a heading) finds the heading it names. */
  headings: readonly string[];
}

/** What an importer answers for a path: the page, or why the link stays as it is. */
export type LinkAnswer = LinkTarget | { left: string };

interface LeftLink {
  from: string;
  target: string;
  reason: string;
}

export interface LinkCounts {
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
 * Its path, its file's name, its folder or the folder's name, which mean nothing once the file is a page.
 * Such a link shows its page's title.
 */
export function namesOnlyTheFile(text: string, link: Pick<ParsedLink, "target" | "path">): boolean {
  const shown = text.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!shown) return true;
  const path = link.path ?? "";
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return [link.target, path, path.split("/").pop(), dir, dir.split("/").pop()].some((n) => n && n.replace(/^\.\//, "").replace(/\/+$/, "") === shown);
}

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
 * `[[Title]]` names the oldest page with that title (lib/links/write.ts). So an imported doc and the
 * folder page made for it can share one: the doc is as old as its first commit, the folder only as old as
 * the import.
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
