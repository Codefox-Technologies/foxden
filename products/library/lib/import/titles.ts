/**
 * How the folder importers title what they bring (`git.ts` for a repository's folder, `client-plan.ts`
 * for client material), as Notion's import does:
 *
 * - **A doc** is titled by its frontmatter `title`, then its first H1, then its file name made readable
 *   (`offers-pricing.md` is "Offers pricing").
 * - **Two docs in one folder that would read alike** (a run of newsletters, each with the frontmatter
 *   title "Codefox Sales Newsletter") take their file names made readable instead, so siblings differ.
 * - **A folder** is its name made readable (`pdf` is "PDF", `summit-promotions-audit-2026-09-23` is
 *   "Summit promotions audit 2026-09-23").
 * - **A doc whose first block is an H1 saying its page's title drops that H1**, so the page does not
 *   say its title twice. Only that exact line goes, from each version that opens with it: a version
 *   whose H1 said something else keeps it. What went is the page's title, which an export carries
 *   beside every version (`page.json`, `lib/export/archive.ts`) and an archive import puts back.
 *
 * A file page keeps its file's name (two renderings of one document, `call-flow.pdf` and
 * `call-flow.docx`, must not share a title links resolve by). A mirrored space (`lib/mirror`) keeps
 * every title as its file has it, and every body as git has it: it is a mirror.
 */
import path from "node:path";
import type { Token } from "markdown-it";
import { markdownIt } from "@/lib/editor/markdown/markdown-it";

/** The longest title a page takes (`pages.title`, as every importer cuts it). */
const MAX_TITLE = 200;

/** Short words a folder or file name writes in lower case that read as capitals. */
const ACRONYMS = new Map(
  ["ai", "api", "crm", "csv", "faq", "gtm", "hr", "icp", "kpi", "mcp", "nda", "pdf", "prd", "sdr", "seo", "ui", "ux", "url"].map((w) => [w, w.toUpperCase()]),
).set("prds", "PRDs");

/**
 * A file or folder name as words: separators become spaces, an ISO date stays whole, a name in
 * capitals is lowered first (`RUN-NOTES` is "Run notes"), known acronyms are capitals, a word that
 * already has a capital keeps it, and the first word starts with one.
 */
export function humanise(name: string): string {
  const raw = name.trim();
  const shouting = /[A-Z]/.test(raw) && !/[a-z]/.test(raw);
  const parts = (shouting ? raw.toLowerCase() : raw).split(/[-_\s]+/).filter(Boolean);
  const words: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    // 2026-09-23 (or 2026-09) is a date, not three words.
    if (/^\d{4}$/.test(parts[i]!) && /^\d{2}$/.test(parts[i + 1] ?? "")) {
      const day = /^\d{2}$/.test(parts[i + 2] ?? "") ? `-${parts[i + 2]}` : "";
      words.push(`${parts[i]}-${parts[i + 1]}${day}`);
      i += day ? 2 : 1;
      continue;
    }
    const word = parts[i]!;
    words.push(ACRONYMS.get(word) ?? word);
  }
  const first = words.findIndex((w) => /^\p{L}/u.test(w));
  if (first >= 0 && words[first] === words[first]!.toLowerCase()) words[first] = words[first]!.charAt(0).toUpperCase() + words[first]!.slice(1);
  return words.join(" ") || raw;
}

/** The plain words of a heading's inline token: its text, code and page links' labels, without markup. */
function inlineText(inline: Token | undefined): string {
  let out = "";
  for (const c of inline?.children ?? []) {
    if (c.type === "text" || c.type === "code_inline") out += c.content;
    else if (c.type === "page_link") out += (c.meta as { label: string | null; target: string }).label ?? c.meta.target;
    else if (c.type === "softbreak" || c.type === "hardbreak") out += " ";
  }
  return out.replace(/\s+/g, " ").trim();
}

/** The `title:` of a doc's frontmatter, unquoted; null without one (or with a block scalar). */
export function frontmatterTitle(markdown: string): string | null {
  const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(markdown);
  const line = fm && /^title:[ \t]*(.*?)[ \t]*$/m.exec(fm[1]!);
  if (!line) return null;
  let value = line[1]!;
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (quoted) value = quoted[2]!;
  else value = value.replace(/[ \t]+#.*$/, "");
  value = value.trim();
  return value && !/^[|>][-+]?$/.test(value) ? value : null;
}

/** The text of a doc's first H1 (`# Title` or a setext `Title\n===`), wherever it is; null without one. */
export function firstHeading(markdown: string): string | null {
  const tokens = markdownIt.parse(markdown, {});
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === "heading_open" && t.tag === "h1") return inlineText(tokens[i + 1]) || null;
  }
  return null;
}

/** A doc's title from its file's name alone, made readable. */
export const fileTitle = (rel: string): string => humanise(path.basename(rel).replace(/\.(md|markdown)$/i, "")).slice(0, MAX_TITLE);

/** A doc's title: its frontmatter `title`, then its first H1, then its file name made readable. */
export function importedDocTitle(markdown: string, rel: string): string {
  const named = frontmatterTitle(markdown) ?? firstHeading(markdown);
  return named ? named.slice(0, MAX_TITLE) : fileTitle(rel);
}

/** Of these docs, the ones whose title another in the same folder has too (by `id`, a path the caller chooses). */
export function sharedTitles(docs: Iterable<{ id: string; folder: string; title: string }>): Set<string> {
  const byKey = new Map<string, string[]>();
  for (const d of docs) {
    const key = `${d.folder}\n${d.title.toLowerCase()}`;
    byKey.set(key, [...(byKey.get(key) ?? []), d.id]);
  }
  return new Set([...byKey.values()].filter((ids) => ids.length > 1).flat());
}

/**
 * The doc without its opening H1 when that H1 says `title`, with the blank lines after it; anything
 * else comes back unchanged. Frontmatter stays where it is: the first block is the one after it.
 */
export function dropTitleHeading(markdown: string, title: string): string {
  const tokens = markdownIt.parse(markdown, {});
  const at = tokens[0]?.type === "frontmatter" ? 1 : 0;
  const open = tokens[at];
  if (open?.type !== "heading_open" || open.tag !== "h1" || !open.map) return markdown;
  if (inlineText(tokens[at + 1]) !== title.trim()) return markdown;
  const lines = markdown.split("\n");
  const [start, end] = open.map as [number, number];
  let after = end;
  while (after < lines.length - 1 && lines[after]!.trim() === "") after++;
  return [...lines.slice(0, start), ...lines.slice(after)].join("\n");
}

/** The rules a folder import titles by, handed to the git importer's writer (a mirror passes none). */
export interface ImportTitles {
  doc: (markdown: string, rel: string) => string;
  folder: (name: string) => string;
  body: (markdown: string, title: string) => string;
}

/** A folder import's rules, `shared` being the docs (by path) titled by their file names because a sibling reads alike (`sharedTitles`). */
export function importTitles(shared: ReadonlySet<string> = new Set()): ImportTitles {
  return {
    doc: (markdown, rel) => (shared.has(rel) ? fileTitle(rel) : importedDocTitle(markdown, rel)),
    folder: humanise,
    body: dropTitleHeading,
  };
}
