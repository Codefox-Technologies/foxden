/**
 * One page per document (H8; lib/pages/renditions.ts, 0078): which file is another format of a doc (a rendition: its
 * PDF, its Word copy), and which files an import leaves out (its skip list). Pure, so the folder, Notion and
 * Confluence importers and `suggest_renditions` pair by one rule.
 *
 * **The rule.** A file is a rendition of a doc when all of these hold:
 *
 * - its format is one a document is exported to (`RENDITION_FORMATS`: PDF, Word, OpenDocument text, rich text);
 * - they are in the same space, so whoever reads one reads the other;
 * - they answer to the same name: a name of each (its title, and its file's name when that is known), its extension
 *   gone, read as words in any case (`Sales_System-v2.pdf` reads as `sales system v2`, as does a doc titled "Sales
 *   System v2");
 * - they are in the same place: the same folder, or the file sits inside the doc, or a folder named for a format
 *   ("PDF", "Word", "Markdown") stands between either of them and that place (`notes/PDF/plan.pdf` beside
 *   `notes/plan.md`, or `notes/PDF/plan.pdf` beside `notes/Markdown/plan.md`).
 *
 * A file two docs answer to by that rule is paired with neither, and is said to be unsure.
 */
import path from "node:path";

/** The formats a document is exported to, by extension, as a page names them. */
export const RENDITION_FORMATS: Readonly<Record<string, string>> = { pdf: "PDF", docx: "Word", doc: "Word", odt: "OpenDocument", rtf: "Rich text" };

/** The extensions a doc's own file has, dropped from its name. */
const DOC_EXTENSIONS = new Set(["md", "markdown"]);

/** Folders an export keeps one format in: a page's place is the folder above one. */
const FORMAT_FOLDERS = new Set(["pdf", "pdfs", "word", "docx", "doc", "markdown", "md", "odt", "rtf"]);

const extensionOf = (name: string) => path.posix.extname(name).slice(1).toLowerCase();

/** What a file's format is called (PDF, Word, ...), from its file name; null for one a document is not exported to. */
export function formatOf(name: string | null | undefined): string | null {
  return name ? (RENDITION_FORMATS[extensionOf(name)] ?? null) : null;
}

/** A name as the rule compares it: its document or rendition extension gone, words only, any case. */
export function nameKey(name: string): string {
  const ext = extensionOf(name);
  const bare = DOC_EXTENSIONS.has(ext) || ext in RENDITION_FORMATS ? name.slice(0, -(ext.length + 1)) : name;
  return bare
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A page (or a file an import is about to make into one) as the rule reads it. */
export interface RenditionCandidate {
  /** What the caller knows it by: a page id, an import key, a path. */
  id: string;
  kind: "doc" | "file" | "artifact";
  /** Its space: only two pages in one space are paired. */
  space: string;
  /** The folder (or page) it sits in, by the same kind of id; null at the top. */
  parent: string | null;
  /** The names it answers to: its title, and its file's name when that is known. */
  names: string[];
}

/** A folder (or a page holding others) a candidate may sit in: its name, and where it sits. */
export interface RenditionFolder {
  name: string;
  parent: string | null;
}

export type RenditionPlace = "same-folder" | "inside" | "format-folder";

export interface RenditionPair {
  file: string;
  doc: string;
  format: string;
  place: RenditionPlace;
}

/**
 * Which files of `candidates` are renditions of which of its docs, by the rule at the top. `folders` names the
 * folders the candidates sit in (by their `parent` ids); a candidate that is itself a folder or a template is
 * left out by the caller. `unsure` lists each file more than one doc answers to.
 */
export function pairRenditions(candidates: RenditionCandidate[], folders: ReadonlyMap<string, RenditionFolder>): { pairs: RenditionPair[]; unsure: Array<{ file: string; docs: string[] }> } {
  // A page's place: its folder, or the folder above it when its own is named for a format.
  const place = (parent: string | null): string | null => {
    const f = parent ? folders.get(parent) : undefined;
    return f && FORMAT_FOLDERS.has(nameKey(f.name)) ? f.parent : parent;
  };
  const docs = new Map<string, RenditionCandidate[]>();
  for (const c of candidates) {
    if (c.kind !== "doc") continue;
    for (const key of new Set(c.names.map(nameKey).filter(Boolean))) docs.set(key, [...(docs.get(key) ?? []), c]);
  }
  const pairs: RenditionPair[] = [];
  const unsure: Array<{ file: string; docs: string[] }> = [];
  for (const f of candidates) {
    if (f.kind !== "file") continue;
    const format = f.names.map(formatOf).find((x) => x !== null);
    if (!format) continue;
    const home = place(f.parent);
    const found = new Map<string, RenditionPlace>();
    for (const key of new Set(f.names.map(nameKey).filter(Boolean))) {
      for (const d of docs.get(key) ?? []) {
        if (d.space !== f.space) continue;
        const where: RenditionPlace | null = f.parent === d.id ? "inside" : f.parent === d.parent ? "same-folder" : home === place(d.parent) ? "format-folder" : null;
        if (where) found.set(d.id, where);
      }
    }
    if (found.size === 1) {
      const [doc, where] = [...found][0]!;
      pairs.push({ file: f.id, doc, format, place: where });
    } else if (found.size > 1) unsure.push({ file: f.id, docs: [...found.keys()].sort() });
  }
  return { pairs, unsure };
}

// ---------------------------------------------------------------------------------------------
// The skip list

/**
 * What an import leaves out unless its map or options say otherwise: code, stylesheets, build and dependency
 * leftovers, test fixtures and system files, none of them a document a person reads. An SVG is kept (a doc may point
 * at its diagram); an install that wants it out adds `*.svg`.
 */
export const DEFAULT_SKIP: readonly string[] = [
  "*.py",
  "*.pyc",
  "*.js",
  "*.mjs",
  "*.cjs",
  "*.ts",
  "*.tsx",
  "*.jsx",
  "*.rb",
  "*.go",
  "*.rs",
  "*.java",
  "*.kt",
  "*.swift",
  "*.c",
  "*.h",
  "*.cpp",
  "*.cs",
  "*.php",
  "*.sh",
  "*.ps1",
  "*.css",
  "*.scss",
  "*.sass",
  "*.less",
  "*.map",
  "*.lock",
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
  "fixtures/",
  "__fixtures__/",
  "test-fixtures/",
  "__snapshots__/",
  "node_modules/",
  "__pycache__/",
];

/** The most patterns a skip list holds, and the longest one. */
export const SKIP_MAX = 200;
export const SKIP_PATTERN_MAX = 200;

/** A glob as a regular expression: `**` any run of folders, `*` any run within one name, `?` one character. */
function globSource(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        out += "(?:.*/)?";
      } else out += ".*";
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

/**
 * A skip list as a test: the pattern that leaves a path out (relative to the import's root, `/` between folders), or
 * null. A pattern is an extension (`.py`, which is `*.py`), a name glob matched against the file's own name (`*.css`,
 * `.DS_Store`), a folder named anywhere on the path (`fixtures/`), or a glob over the whole path (`tests/**`), any
 * case.
 */
export function skipper(patterns: readonly string[]): (rel: string) => string | null {
  const tests = patterns.map((raw) => {
    const p = raw.trim();
    if (p.endsWith("/")) {
      const folder = new RegExp(`(?:^|/)${globSource(p.slice(0, -1))}/`, "i");
      return { raw, test: (rel: string) => folder.test(rel) };
    }
    const glob = /^\.[^./*?]+$/.test(p) ? `*${p}` : p;
    const re = new RegExp(`^${globSource(glob)}$`, "i");
    return glob.includes("/") ? { raw, test: (rel: string) => re.test(rel) } : { raw, test: (rel: string) => re.test(path.posix.basename(rel)) };
  });
  return (rel) => tests.find((t) => t.test(rel))?.raw ?? null;
}

/**
 * An importer script's `--skip`: absent is the default (undefined), `none` (or nothing) skips nothing, else the
 * patterns between commas. Throws for a list `skipListIssue` refuses.
 */
export function skipOption(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const list = value.trim() === "none" ? [] : value.split(",").map((p) => p.trim()).filter(Boolean);
  const issue = skipListIssue(list);
  if (issue) throw new Error(`--skip: ${issue}`);
  return list;
}

/** Why a skip list cannot be used, or null: a list of at most `SKIP_MAX` non-empty patterns. */
export function skipListIssue(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > SKIP_MAX) return `skip is a list of at most ${SKIP_MAX} patterns.`;
  for (const p of value) if (typeof p !== "string" || !p.trim() || p.length > SKIP_PATTERN_MAX) return `Each pattern in skip is a non-empty string of at most ${SKIP_PATTERN_MAX} characters.`;
  return null;
}
