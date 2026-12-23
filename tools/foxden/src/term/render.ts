/** Rendering helpers over a resolved `Capabilities`. `paint` maps a semantic role to an ANSI 16-colour slot: never a
 * literal hex (PRD §9.7): and no-ops when `caps.color === "none"`; `symbol` picks unicode or ASCII by `caps.unicode`. */

import type { Capabilities } from "./capabilities.ts";

/** The palette every command speaks in: `ok` what changed or is well, `warn` what deserves a look, `error` what failed,
 * `action` what foxden is about to do, `target` where it acts (the box, the product, the container), `heading` a
 * section, `dim` the detail around it, `url` a link or path to copy, `accent` the coat. */
export type Role = "ok" | "warn" | "error" | "dim" | "accent" | "heading" | "url" | "action" | "target";

const ROLE_CODES: Record<Role, string> = {
  ok: "32", // green
  warn: "33", // yellow
  error: "31", // red
  dim: "2", // faint
  accent: "33;1", // bold yellow: the coat, mapped to a themeable slot
  heading: "1", // bold, default fg: section titles stay theme-neutral
  url: "36;4", // cyan underline: links and paths the operator will copy
  action: "36;1", // bold cyan: the step about to run
  target: "35;1", // bold magenta: the box, product or container a command acts on
};

export function paint(caps: Capabilities, text: string, role: Role): string {
  if (caps.color === "none") return text;
  return `\x1b[${ROLE_CODES[role]}m${text}\x1b[0m`;
}

export type SymbolKind = "ok" | "warn" | "fail";

const UNICODE_SYMBOLS: Record<SymbolKind, string> = {
  ok: "✓",
  warn: "⚠",
  fail: "✗",
};

/** Spelled out, not punctuation: `XX dns: …` reads as "X X" to a screen reader. */
const ASCII_SYMBOLS: Record<SymbolKind, string> = {
  ok: "OK",
  warn: "WARN",
  fail: "FAIL",
};

export function symbol(caps: Capabilities, kind: SymbolKind): string {
  return caps.unicode ? UNICODE_SYMBOLS[kind] : ASCII_SYMBOLS[kind];
}

/** The middle dot between two facts on one line, and its ASCII spelling. */
export function dot(caps: Pick<Capabilities, "unicode">): string {
  return caps.unicode ? "·" : "-";
}

/** The two other pieces of punctuation the prose leans on. Hard-typed, they reached `TERM=dumb` / `LC_ALL=C` as
 * `→`, `…`: a half-honoured ASCII mode reads as a broken one. */
export function arrow(caps: Pick<Capabilities, "unicode">): string {
  return caps.unicode ? "→" : "->";
}

export function ellipsis(caps: Pick<Capabilities, "unicode">): string {
  return caps.unicode ? "…" : "...";
}

/** The ASCII tier's punctuation fold, applied at the RENDER boundary to prose composed without a `Capabilities` in
 * hand. Never at construction time: `json.ts` derives a refusal's `hints` from a real `→`, so folding early loses
 * them under `--json`. The table is every non-ASCII character the CLI hard-types; tests/unit/render.test.ts re-runs
 * the `src/` sweep it came from, so a newly typed glyph fails the suite. */
const ASCII_FOLD: ReadonlyArray<readonly [RegExp, string]> = [
  [/[—–]/g, "-"],
  [/⇢/g, "->"], // the help's "runs on the box" marker
  [/→/g, "->"],
  [/←/g, "<-"],
  [/…/g, "..."],
  [/·/g, "-"],
  [/•/g, "*"], // the secret mask, and restore's bullet
  [/≥/g, ">="],
  // `§` is legitimate in operator prose and must fold. Belt and braces: the citation that exposed it is gone
  // (audit 08-M2: operator strings must not cite internal documents).
  [/§/g, "S"],
  [/×/g, "x"],
  [/«/g, "<<"],
  [/»/g, ">>"],
  [/[“”]/g, '"'],
  [/[‘’]/g, "'"],
];

export function asciify(caps: Pick<Capabilities, "unicode">, text: string): string {
  if (caps.unicode) return text;
  let out = text;
  for (const [pattern, ascii] of ASCII_FOLD) out = out.replace(pattern, ascii);
  return out;
}

/** Visible width with ANSI SGR stripped: `columns` pads by what the operator sees, not escape-code length. */
export function visibleWidth(text: string): number {
  let width = 0;
  for (const ch of text.replace(/\x1b\[[0-9;]*m/g, "")) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || (cp >= 0x300 && cp <= 0x36f)) continue; // control, combining
    width += isWide(cp) ? 2 : 1;
  }
  return width;
}

/** East Asian wide/fullwidth ranges plus emoji. Not a full wcwidth; only the ranges that reach a CLI's output. */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** The SGR run left open at the end of `text` ("" when closed). Cutting a painted string mid-run leaks the colour
 * across the screen, so `wrap` and `truncate` close what they cut and reopen it. */
function openSgr(text: string): string {
  let open = "";
  for (const match of text.matchAll(/\x1b\[[0-9;]*m/g)) {
    open = match[0] === "\x1b[0m" ? "" : match[0];
  }
  return open;
}

const RESET = "\x1b[0m";

/** Cut `text` to `width` visible cells, ending in `tail` when anything was dropped. ANSI-aware. */
export function truncate(text: string, width: number, tail = "…"): string {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  const budget = Math.max(0, width - visibleWidth(tail));
  let out = "";
  let used = 0;
  const sgr = /^\x1b\[[0-9;]*m/;
  for (let i = 0; i < text.length; ) {
    const match = sgr.exec(text.slice(i));
    if (match) {
      out += match[0];
      i += match[0].length;
      continue;
    }
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const w = visibleWidth(ch);
    if (used + w > budget) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  return out + tail + (openSgr(out) ? RESET : "");
}

/** Break `text` to `width` visible cells on word boundaries, indenting continuations by `indent`; a token longer than
 * the line is hard-broken. The terminal wraps anything we don't: but to column 0 and mid-word, which destroyed the
 * product page's numbering and the list cards' art gutter. */
export function wrap(text: string, width: number, indent = 0): string[] {
  // Leading whitespace is a gutter, not a word: keep it, or re-wrapping an indented line flattens it. It may sit
  // inside a colour: `paint` opens its escape before the spaces, so a painted note once wrapped to column 0.
  const [head, colour, lead] = /^((?:\x1b\[[0-9;]*m)*)( *)/.exec(text)!;
  if (lead!.length > 0 && visibleWidth(text) > width) {
    return wrap(colour + text.slice(head.length), width - lead!.length, indent).map((line) => lead + line);
  }
  const first = Math.max(8, width);
  const rest = Math.max(8, width - indent);
  if (visibleWidth(text) <= first) return [text];
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  let line = "";
  let used = 0;
  const room = () => (lines.length === 0 ? first : rest);
  const flush = () => {
    lines.push(line);
    line = "";
    used = 0;
  };
  for (const word of text.split(" ")) {
    let token = word;
    const w = visibleWidth(token);
    if (line !== "" && used + 1 + w > room()) flush();
    if (line === "" && w > room()) {
      // A token wider than the line: break it at the margin, repeatedly.
      while (visibleWidth(token) > room()) {
        const head = truncate(token, room(), "");
        lines.push(head);
        token = token.slice(head.length);
      }
      line = token;
      used = visibleWidth(token);
      continue;
    }
    line = line === "" ? token : `${line} ${token}`;
    used = line === token ? w : used + 1 + w;
  }
  if (line !== "") lines.push(line);

  // Re-open on each continuation whatever colour was open at the cut.
  const out: string[] = [];
  let carry = "";
  for (const [i, raw] of lines.entries()) {
    const body = carry + raw;
    const open = openSgr(body);
    out.push((i === 0 ? "" : pad) + body + (open ? RESET : ""));
    carry = open;
  }
  return out;
}

/** Below this a column is not worth keeping legible; the budget gives up rather than shave every column to nothing. */
const MIN_COLUMN = 8;

/** A wrapping last column is never shaved below this: at 60 columns `mcp list`'s address column would keep a 32-cell
 * URL's width and push every row past the edge. */
const MAX_WORD_FLOOR = 24;

/** The narrowest a column may be shaved to without breaking a word: its longest word, gutter included (`services`'
 * grid once printed "visibly-disabl / ed"). A token nothing can shorten keeps its column that wide: the row overflows
 * rather than breaking a token into something uncopyable. Exception: a last column the caller asked to wrap (`capped`)
 * breaks past `MAX_WORD_FLOOR`, since the alternative is every other row overflowing. */
function floorOf(cells: readonly string[], capped: boolean): number {
  let longest = 0;
  for (const cell of cells) {
    const lead = /^ */.exec(cell)![0].length;
    for (const word of cell.split(" ")) longest = Math.max(longest, lead + visibleWidth(word));
  }
  return Math.max(MIN_COLUMN, capped ? Math.min(MAX_WORD_FLOOR, longest) : longest);
}

/** The house two-column-plus layout: pad every cell to its column's widest visible width, join with two spaces (cells
 * may already be painted; the last cell is unpadded). `maxWidth` is the row budget: past it the widest *non-final*
 * column gives width back until the grid fits or every column is at its longest word: without it an 89-cell
 * `foxden services` row wrapped to column 0. A narrowed column WRAPS inside its width, never dropping its tail.
 * The last column keeps its width by default (`doctor` reads results back one line per row); a caller that can take
 * a wrapped row says `wrapLast`, and then every column shares the shaving, widest first. */
export function columns(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  maxWidth?: number,
  wrapLast = false,
): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, visibleWidth(cell));
    });
  }
  if (maxWidth !== undefined && widths.length > 1) {
    const gaps = 2 * (widths.length - 1);
    let total = widths.reduce((a, b) => a + b, 0) + gaps;
    // The widest column gives a cell back, then whichever is widest now, until the grid fits or every column is at
    // its floor, so two wide prose columns share the width; ties go to the later column. It used to be all or nothing:
    // if the shaveable columns could not cover the overrun, nothing was shaved and the row ran past the edge anyway.
    const shaveable = wrapLast ? widths.length : widths.length - 1;
    const floors = widths.map((_, i) => floorOf(rows.map((row) => row[i] ?? ""), wrapLast && i === widths.length - 1));
    while (total > maxWidth) {
      let widest = -1;
      for (let i = 0; i < shaveable; i++) {
        if (widths[i]! > floors[i]! && (widest === -1 || widths[i]! >= widths[widest]!)) widest = i;
      }
      if (widest === -1) break;
      widths[widest]!--;
      total--;
    }
  }
  return rows.flatMap((row) => {
    const cells = row.map((cell, i) => wrap(cell, widths[i]!));
    const height = Math.max(...cells.map((lines) => lines.length));
    const out: string[] = [];
    for (let line = 0; line < height; line++) {
      out.push(
        cells
          .map((lines, i) => {
            const text = lines[line] ?? "";
            return i === row.length - 1
              ? text
              : text + " ".repeat(Math.max(0, widths[i]! - visibleWidth(text)));
          })
          .join("  ")
          .trimEnd(),
      );
    }
    return out;
  });
}

/** Where a command acts, as one line it opens with: `▸ Fennec on deploy@203.0.113.7` (or `in the suite container`).
 * The box and product wear the `target` colour so a wrong one is visible before anything runs. */
export function whereLine(caps: Capabilities, where: { product?: string; box: string; container?: string }): string {
  const mark = paint(caps, caps.unicode ? "▸" : ">", "action");
  const parts = [
    where.product ? paint(caps, where.product, "target") : null,
    `on ${paint(caps, where.box, "target")}`,
    where.container ? `in ${paint(caps, where.container, "target")}` : null,
  ].filter((x) => x !== null);
  return `${mark} ${parts.join(" ")}`;
}
