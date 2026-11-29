/**
 * The markdown-it instance the codec parses with: CommonMark plus GFM's tables, strikethrough,
 * task items and autolinks, GitHub's alerts as callouts, `[[page links]]`, frontmatter, and raw
 * HTML. Its block rules are wrapped to note on each token how the source wrote it (a `*` bullet,
 * a `~~~` fence, a padded table row), which markdown-it's tokens do not carry, so the codec can
 * write an unchanged block back exactly as it was.
 */
import MarkdownIt, { type StateBlock, type StateCore, type StateInline, type Token } from "markdown-it";
import { imageSizeAt } from "../image-size";
import { CALLOUT_KINDS } from "../extensions";

type BlockRule = (state: StateBlock, startLine: number, endLine: number, silent: boolean) => boolean;
interface RuleEntry { name: string; fn: BlockRule; alt: string[] }

/** The text of `line` after its container prefixes and indentation. */
export function lineText(state: StateBlock, line: number): string {
  return state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]!);
}

/** The first line of the source line `line` sits on, container prefixes included. */
function sourceLine(state: StateBlock, line: number): string {
  return state.src.slice(state.src.lastIndexOf("\n", state.bMarks[line]! - 1) + 1, state.eMarks[line]!);
}

/**
 * Wraps every block rule (keeping its place and alternates) so the first token it pushes notes any
 * indentation beyond its container's, and `after[name]` can note the rest from the rule's state.
 */
function wrapBlockRules(md: MarkdownIt, after: Record<string, (state: StateBlock, startLine: number, tokens: Token[]) => void>) {
  for (const entry of [...(md.block.ruler as unknown as { __rules__: RuleEntry[] }).__rules__]) {
    const original = entry.fn;
    md.block.ruler.at(entry.name, (state, startLine, endLine, silent) => {
      const from = state.tokens.length;
      const indent = state.sCount[startLine]! - state.blkIndent;
      const ok = original(state, startLine, endLine, silent);
      if (!ok || silent) return ok;
      const tokens = state.tokens.slice(from);
      after[entry.name]?.(state, startLine, tokens);
      // A list's items each have their own indentation (below); the list has none of its own.
      if (indent > 0 && indent < 4 && tokens[0] && entry.name !== "list" && entry.name !== "code") tokens[0].meta = { ...tokens[0].meta, indent };
      return ok;
    }, { alt: entry.alt });
  }
}

/** `---` YAML `---` at the very top of a doc, kept whole. */
function frontmatter(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (startLine !== 0 || state.blkIndent !== 0 || state.src.slice(0, state.eMarks[0]).trimEnd() !== "---") return false;
  for (let line = 1; line < endLine; line++) {
    const text = state.src.slice(state.bMarks[line], state.eMarks[line]).trimEnd();
    if (text !== "---" && text !== "...") continue;
    if (silent) return true;
    const token = state.push("frontmatter", "", 0);
    token.content = state.src.slice(0, state.eMarks[line]);
    token.map = [0, line + 1];
    state.line = line + 1;
    return true;
  }
  return false;
}

/** `[[target]]` and `[[target|label]]`, one line, no brackets inside. */
function pageLink(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const end = src.indexOf("]]", pos + 2);
  if (end < 0 || end + 2 > state.posMax) return false;
  const inner = src.slice(pos + 2, end);
  if (!inner.trim() || /[[\]\n]/.test(inner)) return false;
  if (!silent) {
    const bar = inner.search(/\\?\|/);
    const token = state.push("page_link", "", 0);
    token.meta = bar < 0
      ? { target: inner, label: null }
      : { target: inner.slice(0, bar), label: inner.slice(bar + (inner[bar] === "\\" ? 2 : 1)) };
  }
  state.pos = end + 2;
  return true;
}

/**
 * `{width=small}` straight after an image (../image-size.ts): the image's size, said in the page's own Markdown. Read
 * only there, with nothing between, so braces anywhere else are text as they always were; an escaped `\{` is text
 * too, which is how the writer keeps a literal one after an image.
 */
function imageWidth(state: StateInline, silent: boolean): boolean {
  // Text typed since the image waits in `pending` until the next token: with any there, the brace is not straight after it.
  if (state.src.charCodeAt(state.pos) !== 0x7b || state.pending) return false;
  const image = state.tokens[state.tokens.length - 1];
  if (image?.type !== "image" || image.meta?.size) return false;
  const said = imageSizeAt(state.src.slice(state.pos, state.posMax));
  if (!said) return false;
  if (!silent) image.meta = { ...image.meta, size: said.size };
  state.pos += said.length;
  return true;
}

const CALLOUT = new RegExp(`^\\[!(${CALLOUT_KINDS.join("|")})\\][ \\t]*(?:\\n|$)`, "i");
const TASK = /^\[([ xX])\](?=[ \t]|$)[ \t]*/;

/** Drops the first line of an inline token: its content and the child tokens up to the first soft break. */
function dropFirstLine(inline: Token, length: number): boolean {
  inline.content = inline.content.slice(length);
  const children = inline.children ?? [];
  const lineBreak = children.findIndex((c) => c.type === "softbreak");
  inline.children = lineBreak < 0 ? [] : children.slice(lineBreak + 1);
  return lineBreak >= 0;
}

/** GitHub alerts (`> [!note]`) become callouts; `[ ]` and `[x]` items become task items. */
function calloutsAndTasks(state: StateCore) {
  const tokens = state.tokens;
  for (let i = 0; i + 2 < tokens.length; i++) {
    const open = tokens[i]!;
    const inline = tokens[i + 2]!;
    if (tokens[i + 1]!.type !== "paragraph_open" || inline.type !== "inline") continue;

    if (open.type === "blockquote_open") {
      const m = CALLOUT.exec(inline.content);
      if (!m) continue;
      let depth = 0, close = i;
      for (; close < tokens.length; close++) {
        if (tokens[close]!.type === "blockquote_open") depth++;
        else if (tokens[close]!.type === "blockquote_close" && --depth === 0) break;
      }
      open.type = "callout_open";
      tokens[close]!.type = "callout_close";
      open.meta = { kind: m[1]!.toLowerCase(), marker: m[0].trimEnd() };
      if (dropFirstLine(inline, m[0].length)) tokens[i + 1]!.map![0]! += 1;
      else tokens.splice(i + 1, 3);
    } else if (open.type === "list_item_open") {
      const m = TASK.exec(inline.content);
      const first = inline.children?.[0];
      if (!m || first?.type !== "text" || !first.content.startsWith(m[0].trimEnd())) continue;
      open.meta = { ...open.meta, task: m[1] };
      inline.content = inline.content.slice(m[0].length);
      first.content = first.content.slice(m[0].length).replace(/^[ \t]+/, "");
    }
  }
}

function createMarkdownIt(): MarkdownIt {
  const md = new MarkdownIt("default", { html: true, linkify: true, typographer: false });
  // GFM autolinks: a scheme or an email, never a bare `example.md`, and not `//host`.
  md.linkify.set({ fuzzyLink: false });
  md.linkify.add("//", null);

  md.block.ruler.before("table", "frontmatter", frontmatter);
  md.inline.ruler.before("link", "page_link", pageLink);
  md.inline.ruler.after("image", "image_width", imageWidth);
  md.core.ruler.after("inline", "callouts_tasks", calloutsAndTasks);

  wrapBlockRules(md, {
    list: (state, _start, tokens) => {
      for (const t of tokens) {
        if (t.type !== "list_item_open" || t.meta?.line) continue;
        const line = t.map![0]!;
        const indent = state.sCount[line]! - state.blkIndent;
        t.meta = indent > 0 ? { line: lineText(state, line), indent } : { line: lineText(state, line) };
      }
    },
    // Continuation lines less indented than their container ("lazy"), kept whole with their prefixes.
    paragraph: (state, start, tokens) => {
      const lazy: [number, string][] = [];
      for (let line = start + 1; line < tokens[0]!.map![1]!; line++)
        if (state.sCount[line]! < state.blkIndent) lazy.push([line - start, sourceLine(state, line)]);
      if (lazy.length) tokens[0]!.meta = { lazy };
    },
    lheading: (state, _start, tokens) => { tokens[0]!.meta = { underline: lineText(state, tokens[0]!.map![1]! - 1) }; },
    heading: (state, start, tokens) => { tokens[0]!.meta = { line: lineText(state, start) }; },
    hr: (state, start, tokens) => { tokens[0]!.meta = { line: lineText(state, start) }; },
    fence: (state, start, tokens) => {
      const t = tokens[0]!;
      const last = t.map![1]! - 1;
      const close = last > start ? lineText(state, last) : "";
      const closed = close.trimEnd().length >= t.markup.length && new RegExp(`^\\${t.markup[0]}+\\s*$`).test(close);
      t.meta = { open: lineText(state, start), close: closed ? close : null };
    },
    table: (state, start, tokens) => {
      tokens[0]!.meta = { delim: lineText(state, start + 1) };
      for (const t of tokens) if (t.type === "tr_open") t.meta = { line: lineText(state, t.map![0]!) };
    },
    // Link reference definitions leave no token; keep them as written, where they were.
    reference: (state, start) => {
      const token = state.push("md_raw", "", 0);
      token.content = state.getLines(start, state.line, state.blkIndent, false).replace(/\n+$/, "");
      token.map = [start, state.line];
    },
  });
  return md;
}

export const markdownIt = createMarkdownIt();
