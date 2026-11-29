/**
 * Tiny, dependency-free markdown block parser scoped to what our AI notes
 * actually emit: headings, (nested/ordered/task) lists, pipe tables, quotes,
 * dividers, and paragraphs. components/Markdown.tsx renders the result — the
 * split keeps parsing pure and testable, and the JSX purely presentational.
 */

export type InlineToken = { type: "text" | "bold" | "em" | "code"; text: string };

export type Block =
  | { type: "heading"; level: number; text: string; line?: number }
  | { type: "p"; text: string; line?: number }
  | { type: "hr" }
  | { type: "quote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: ListItem[] }
  | { type: "table"; header: string[]; rows: string[][] };

export interface ListItem {
  text: string;
  /** 0 = top level, 1 = one indent in (two+ leading spaces). */
  indent: number;
  /** Present only for `- [ ]` / `- [x]` task items. */
  task?: "todo" | "done";
  /** Source line index, only when parsed with `{ lines: true }`. */
  line?: number;
}

/** Inline styles: `code`, **bold**, *em*, _em_. Flat — no nesting inside styles. */
export function inlineTokens(text: string): InlineToken[] {
  const parts = text.split(/(`[^`]+`|\*\*.+?\*\*|\*[^*\s][^*]*\*|_[^_]+_)/g).filter(Boolean);
  return parts.map((p): InlineToken => {
    if (p.startsWith("`") && p.endsWith("`") && p.length > 2) return { type: "code", text: p.slice(1, -1) };
    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) return { type: "bold", text: p.slice(2, -2) };
    if (p.startsWith("*") && p.endsWith("*") && p.length > 2) return { type: "em", text: p.slice(1, -1) };
    if (p.startsWith("_") && p.endsWith("_") && p.length > 2) return { type: "em", text: p.slice(1, -1) };
    return { type: "text", text: p };
  });
}

const HR = /^(-{3,}|\*{3,}|_{3,})$/;
const BULLET = /^(\s*)[-*]\s+(.*)$/;
const ORDERED = /^(\s*)\d+[.)]\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const TABLE_ROW = /^\|(.+)\|$/;
const TABLE_SEP = /^\|(\s*:?-{2,}:?\s*\|)+$/;

function splitRow(line: string): string[] {
  return line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

/**
 * `lines: true` stamps each heading, paragraph and list item with the index of
 * the one source line it came from — what the owner's "remove this line"
 * action sends back, so the server deletes exactly that line. Off by default
 * so every other caller (and every structural assertion) sees the plain shape.
 */
export function parseBlocks(source: string, opts: { lines?: boolean } = {}): Block[] {
  const lines = source.split("\n").map((l) => l.trimEnd());
  const at = (i: number) => (opts.lines ? { line: i } : {});
  const blocks: Block[] = [];
  let list: { ordered: boolean; items: ListItem[] } | null = null;
  let quote: string[] | null = null;

  const flushList = () => {
    if (list) blocks.push({ type: "list", ...list });
    list = null;
  };
  const flushQuote = () => {
    if (quote) blocks.push({ type: "quote", lines: quote });
    quote = null;
  };
  const flushAll = () => {
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.trim() === "") {
      flushAll();
      continue;
    }
    if (HR.test(line.trim())) {
      flushAll();
      blocks.push({ type: "hr" });
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushAll();
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2], ...at(i) });
      continue;
    }
    // A table needs its separator row on the very next line — a lone pipe-y
    // sentence stays a paragraph.
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1].trim())) {
      flushAll();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 1; // skip the separator
      while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1])) {
        rows.push(splitRow(lines[++i]));
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const bullet = line.match(BULLET);
    const ordered = bullet ? null : line.match(ORDERED);
    if (bullet || ordered) {
      flushQuote();
      const m = (bullet ?? ordered)!;
      const isOrdered = !!ordered;
      if (list && list.ordered !== isOrdered) flushList();
      if (!list) list = { ordered: isOrdered, items: [] };
      const indent = m[1].length >= 2 ? 1 : 0;
      const task = m[2].match(TASK);
      list.items.push(
        task
          ? { text: task[2], indent, task: task[1] === " " ? "todo" : "done", ...at(i) }
          : { text: m[2], indent, ...at(i) },
      );
      continue;
    }
    const quoted = line.match(/^>\s?(.*)$/);
    if (quoted) {
      flushList();
      (quote ??= []).push(quoted[1]);
      continue;
    }
    flushAll();
    blocks.push({ type: "p", text: line, ...at(i) });
  }
  flushAll();
  return blocks;
}
