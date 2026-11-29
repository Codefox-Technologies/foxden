/**
 * The error card (UX plan §4, M6): the one shape a failure takes on a
 * terminal: rule, `✗ <title>`, `observed:` quoting the box, `→ <fix>` lines,
 * then the menu's edges. Render-only `(caps, card) → lines`, no I/O, so the
 * words match the string `failJson` puts in the `--json` document; fix lines
 * keep the `→ <fix>` grammar `hintsIn` reads (ASCII `-> <fix>` too).
 * SECURITY: EVERY text goes through `stripEscapes` (untrusted.ts), not just
 * `observed`: a container name carrying OSC 52 must not reach the operator's
 * clipboard through an error message about it. House strings are unchanged.
 */

import type { Capabilities } from "./capabilities.ts";
import { arrow, asciify, dot, paint, symbol, wrap, type Role, type SymbolKind } from "./render.ts";
import { stripEscapes } from "./untrusted.ts";

export interface Card {
  /** What failed: one line, the refusal's own first line, verbatim. */
  title: string;
  /** What the box said, one entry per line. Untrusted: filtered here. */
  observed?: string[];
  /** Each a runnable command; rendered `→ <fix>`. */
  fix?: string[];
  /** The keys that leave this screen, e.g. `["esc back", "q quit"]`. */
  edges?: string[];
}

/** Past ~72 cells a card reads as a paragraph; never below 20, so a narrow
 * window still gets a recognisable rule. */
const CARD_WIDTH = 72;
const MIN_WIDTH = 20;

function cardWidth(caps: Capabilities): number {
  return Math.max(MIN_WIDTH, Math.min(CARD_WIDTH, caps.columns));
}

function render(caps: Capabilities, role: Role, mark: SymbolKind, card: Card): string[] {
  const width = cardWidth(caps);
  const lines: string[] = [];
  lines.push(paint(caps, (caps.unicode ? "─" : "-").repeat(width), role));

  const head = `${paint(caps, symbol(caps, mark), role)} ${asciify(caps, stripEscapes(card.title))}`;
  // Continuations sit under the title text, not under the mark.
  lines.push(...wrap(head, width, symbol(caps, mark).length + 1));

  if (card.observed && card.observed.length > 0) {
    lines.push(paint(caps, "  observed:", "dim"));
    for (const raw of card.observed) {
      // Filter first, fold second: the fold sees only filtered bytes.
      const clean = asciify(caps, stripEscapes(raw));
      lines.push(...wrap(`    ${clean}`, width));
    }
  }

  for (const fix of card.fix ?? []) {
    const line = `  ${arrow(caps)} ${asciify(caps, stripEscapes(fix))}`;
    // Hung under itself: two gutter, one arrow, one space.
    for (const wrapped of wrap(line, width, arrow(caps).length + 1)) lines.push(paint(caps, wrapped, "dim"));
  }

  if (card.edges && card.edges.length > 0) {
    const edges = card.edges.map((edge) => asciify(caps, edge)).join(` ${dot(caps)} `);
    for (const wrapped of wrap(`  ${edges}`, width)) lines.push(paint(caps, wrapped, "dim"));
  }
  return lines;
}

/** A refusal: red rule, `✗`, the fix as a runnable command. */
export function errorCard(caps: Capabilities, card: Card): string[] {
  return render(caps, "error", "fail", card);
}

/** Same shape in the warn role, for the thing that went on anyway. */
export function warnCard(caps: Capabilities, card: Card): string[] {
  return render(caps, "warn", "warn", card);
}

/** A house-style refusal as a card: first line the title, `→` lines the fixes,
 * the rest observed: so `failJson` draws from the exact string it emits. */
export function cardFromMessage(message: string): Card {
  const [first = "", ...rest] = message.split("\n");
  const card: Card = { title: first };
  const fix: string[] = [];
  const observed: string[] = [];
  for (const line of rest) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("→") || trimmed.startsWith("->")) fix.push(trimmed.replace(/^(→|->)/, "").trim());
    else observed.push(trimmed);
  }
  if (observed.length > 0) card.observed = observed;
  if (fix.length > 0) card.fix = fix;
  return card;
}
