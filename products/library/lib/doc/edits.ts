/**
 * Small edits to a doc's markdown (`edit_page`, design §12, release 3), applied in order to the text as each edit
 * before it left it, all or none: the first edit that cannot apply stops the lot, and says why with what the caller
 * needs to fix it (how many times its text occurs and on which lines, or the page's outline).
 *
 * - `replace`: `old` exactly, which must occur once (or `replaceAll`), by `new`; `new` empty takes it out.
 * - `append` / `prepend`: text at the end of the doc, or at its top after the front matter; with `section`, at the
 *   end of that section's own text or right under its heading. Appended text that starts with a heading goes after
 *   the section's subsections instead, so a new subsection lands after the last one.
 * - `replace_section`: everything under the section's heading, its subsections too. Text that starts with a heading
 *   at the section's level or above replaces the heading as well.
 * - `insert_after_section`: text after the section and its subsections.
 * - `set_properties`: front matter keys (lib/doc/front-matter.ts).
 *
 * Added text is its own block: one blank line before and after it, except that a list item next to a list item, or
 * a table row next to a table row, joins its list or table. Pure.
 */
import { findSection, outlineOf, sectionSummary, type Section } from "./sections";
import { setProperties, type PropertyValue } from "./front-matter";

export type Edit =
  | { op: "replace"; old: string; new: string; replaceAll?: boolean }
  | { op: "append"; text: string; section?: string | null }
  | { op: "prepend"; text: string; section?: string | null }
  | { op: "replace_section"; section: string; text: string }
  | { op: "insert_after_section"; section: string; text: string }
  | { op: "set_properties"; properties: Record<string, PropertyValue> };

export const EDIT_OPS = ["replace", "append", "prepend", "replace_section", "insert_after_section", "set_properties"] as const;

/** Edits that only add text: they may apply to the page as it is now, with no base version. */
export const addsOnly = (edits: readonly Edit[]) => edits.every((e) => e.op === "append" || e.op === "prepend" || e.op === "insert_after_section");

/** Edits that read nothing of the page to apply: an agent may make them to a version it cannot read (§16.4). */
export const blind = (edits: readonly Edit[]) => edits.every((e) => (e.op === "append" || e.op === "prepend") && !e.section);

export interface Line {
  line: number;
  text: string;
}

export type EditMiss =
  | { reason: "no-match"; edit: number; count: 0; near: Line[] }
  | { reason: "several-matches"; edit: number; count: number; lines: Line[] }
  | { reason: "no-section"; edit: number; section: string; outline: ReturnType<typeof sectionSummary>[] }
  | { reason: "several-sections"; edit: number; section: string; candidates: ReturnType<typeof sectionSummary>[] }
  | { reason: "bad-property"; edit: number; message: string };

export interface Applied {
  op: Edit["op"];
  /** The line the edit's text starts on in the new doc, from 1. */
  line: number;
  /** A replace's matches, all replaced. */
  count?: number;
  /** A section edit's section. */
  section?: string;
}

export type EditsResult = { ok: true; markdown: string; applied: Applied[] } | { ok: false; miss: EditMiss };

/** The most lines a refusal lists. */
const MAX_LINES = 10;

const LEADING_BLANK = /^([ \t]*\r?\n)+/;
const TRAILING_BLANK = /(\r?\n[ \t]*)+$/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])(\s|$)/;

const lineAt = (md: string, offset: number) => md.slice(0, offset).split("\n").length;
const lastLine = (s: string) => s.slice(s.lastIndexOf("\n") + 1);
const firstLine = (s: string) => s.split("\n", 1)[0]!;
const listKind = (line: string) => LIST_ITEM.exec(line)?.[1]?.replace(/\d+/, "1") ?? null;

/** Whether two blocks meet on one line break: list items of one list, or rows of one table. */
function joins(before: string, after: string): boolean {
  const a = lastLine(before);
  const b = firstLine(after);
  const kind = listKind(a);
  if (kind && kind === listKind(b)) return true;
  return a.trimStart().startsWith("|") && b.trimStart().startsWith("|");
}

/** `md` with [from, to) replaced by `add` as blocks of their own; where `add` starts in the result. */
function splice(md: string, from: number, to: number, add: string): { markdown: string; at: number } {
  const head = md.slice(0, from).replace(TRAILING_BLANK, "");
  const tail = md.slice(to).replace(LEADING_BLANK, "");
  const body = add.replace(LEADING_BLANK, "").replace(TRAILING_BLANK, "");
  let out = head;
  let at = head.length;
  for (const [i, part] of [body, tail].entries()) {
    if (!part) continue;
    if (out) out += joins(out, part) ? "\n" : "\n\n";
    if (i === 0) at = out.length;
    out += part;
  }
  if (!body) at = out.length;
  // With nothing after it, the doc ends as it did; a doc that was empty ends with a line break.
  if (!tail && out && (md === "" || /\n$/.test(md))) out += "\n";
  return { markdown: out, at };
}

/** Where `old` occurs in `md`, without overlaps. */
function occurrences(md: string, old: string): number[] {
  const found: number[] = [];
  for (let i = md.indexOf(old); i >= 0; i = md.indexOf(old, i + old.length)) found.push(i);
  return found;
}

/** Lines that say `old`'s first line ignoring case and spacing: where the caller probably meant. */
function nearLines(md: string, old: string): Line[] {
  const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = squash(old.split("\n").find((l) => l.trim()) ?? "");
  if (!wanted) return [];
  return md
    .split("\n")
    .map((text, i) => ({ line: i + 1, text }))
    .filter((l) => squash(l.text).includes(wanted))
    .slice(0, MAX_LINES);
}

/** Whether `text` opens with a heading, and its level. */
function openingHeading(text: string): number | null {
  const first = outlineOf(text).sections[0];
  return first && !text.slice(0, first.offset).trim() ? first.level : null;
}

function section(md: string, ref: string, edit: number): { ok: true; section: Section } | { ok: false; miss: EditMiss } {
  const outline = outlineOf(md);
  const found = findSection(outline, ref);
  if (found.ok) return found;
  return found.reason === "several-sections"
    ? { ok: false, miss: { reason: "several-sections", edit, section: ref, candidates: found.candidates.map(sectionSummary) } }
    : { ok: false, miss: { reason: "no-section", edit, section: ref, outline: outline.sections.map(sectionSummary) } };
}

export function applyEdits(markdown: string, edits: readonly Edit[]): EditsResult {
  let md = markdown;
  const applied: Applied[] = [];
  for (const [i, e] of edits.entries()) {
    if (e.op === "replace") {
      const found = e.old ? occurrences(md, e.old) : [];
      if (found.length === 0) return { ok: false, miss: { reason: "no-match", edit: i, count: 0, near: nearLines(md, e.old) } };
      if (found.length > 1 && !e.replaceAll) {
        return { ok: false, miss: { reason: "several-matches", edit: i, count: found.length, lines: found.slice(0, MAX_LINES).map((at) => ({ line: lineAt(md, at), text: md.split("\n")[lineAt(md, at) - 1]! })) } };
      }
      const line = lineAt(md, found[0]!);
      md = md.split(e.old).join(e.new);
      applied.push({ op: e.op, line, count: found.length });
      continue;
    }
    if (e.op === "set_properties") {
      const set = setProperties(md, e.properties);
      if (!set.ok) return { ok: false, miss: { reason: "bad-property", edit: i, message: set.message } };
      md = set.markdown;
      applied.push({ op: e.op, line: 1 });
      continue;
    }
    let from: number;
    let to: number;
    let named: string | undefined;
    if ((e.op === "append" || e.op === "prepend") && !e.section) {
      from = to = e.op === "append" ? md.length : (outlineOf(md).frontMatter?.end ?? 0);
    } else {
      const s = section(md, e.section!, i);
      if (!s.ok) return s;
      named = s.section.id;
      const heading = openingHeading(e.text);
      if (e.op === "prepend") from = to = s.section.bodyOffset;
      else if (e.op === "append") from = to = heading === null ? s.section.ownEnd : s.section.end;
      else if (e.op === "insert_after_section") from = to = s.section.end;
      else [from, to] = [heading !== null && heading <= s.section.level ? s.section.offset : s.section.bodyOffset, s.section.end];
    }
    const done = splice(md, from, to, e.text);
    md = done.markdown;
    applied.push({ op: e.op, line: lineAt(md, done.at), ...(named ? { section: named } : {}) });
  }
  return { ok: true, markdown: md, applied };
}
