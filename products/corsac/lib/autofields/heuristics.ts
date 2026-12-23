import { defaultSizeFor, type FieldType } from "@/lib/documents/field-types";
import { atLeastDefaultSize, inferType, type FieldCandidate } from "./candidate";
import { clampRect, viewportRectToFraction } from "./geometry";
import { spanRect, textIn, type PageText, type TextLine } from "./text";
import type { VecRect } from "./vector";

/**
 * The least reliable detector: detect.ts runs it only on pages where the other two found nothing, it loses
 * every tie, and everything it places is optional, because a guessed box must never block a signer from
 * finishing.
 * Every signal needs a label before it places anything: the label is the only evidence that a mark is a place
 * to sign, and a wrong signature box is worse than none.
 */

/** Four or more underscores, optionally broken by spaces, as one blank. */
const BLANK_RE = /_(?:[_\s]*_)?_{2,}/g;
/** The colon is optional: printed blanks are captioned both ways. */
const LABEL_BEFORE_RE = /([A-Za-z][A-Za-z'’.\- ]{1,30}?)\s*:?\s*$/;
/** The colon is mandatory here: without it every sentence would end in a label and the page fill with fields. */
const TRAILING_LABEL_RE = /([A-Za-z][A-Za-z'’.\- ]{1,30}?)\s*:\s*$/;

/** Widest a guessed box may grow into empty space, as a page fraction. */
const MAX_GUESS_W = 0.35;

/** A tick box typed as a character: there is no vector mark, the glyph is the box. */
const CHECKBOX_GLYPHS = /[\u2610\u2611\u2612\u25A1\u25A2\u2751\u2752]/g;

const MAX_CAPTION = 40;

/** Words that name one side of an agreement. Checked without case or accents, like `inferType`. */
const PARTY_LABEL_RE =
  /\b(party\s*[a-z0-9]+|first\s*party|second\s*party|third\s*party|buyer|seller|purchaser|vendor|landlord|tenant|lessor|lessee|licensor|licensee|disclosing\s*party|receiving\s*party|employer|employee|borrower|lender|grantor|grantee|contractor|client)\b/;

function partyHintFromLabel(label: string | null): string | null {
  if (!label) return null;
  const s = label
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  const m = PARTY_LABEL_RE.exec(s);
  return m ? m[0].replace(/\s+/g, " ").trim() : null;
}

/**
 * The same type and label at more than one x on a page is a repeated per-party block, such as a two-column
 * signature block. A label that names a party wins over position. The hint carries only the page and the
 * column, so the left column of every such block on the page is one party.
 */
function assignColumnPartyHints(candidates: FieldCandidate[]): void {
  const groups = new Map<string, FieldCandidate[]>();
  for (const c of candidates) {
    if (c.partyHint) continue;
    const key = `${c.type}::${(c.label ?? "").trim().toLowerCase()}`;
    const group = groups.get(key);
    if (group) group.push(c);
    else groups.set(key, [c]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    [...group]
      .sort((a, b) => a.rect.x - b.rect.x)
      .forEach((c, i) => {
        c.partyHint = `col:${c.page}:${i}`;
      });
  }
}

/** As a multiple of the caption's own height: a caption hugs the line it names, the next paragraph does not. */
const CAPTION_GAP = 1.5;

const CROSS_TOLERANCE = 2;

const rightOf = (r: VecRect) => r.left + r.w;
const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
  Math.min(a1, b1) - Math.max(a0, b0) > 0;

function lineLeft(l: TextLine): number {
  return l.pieces[0].left;
}
function lineRight(l: TextLine): number {
  const last = l.pieces[l.pieces.length - 1];
  return last.left + last.w;
}

function labelBefore(line: TextLine, start: number): string | null {
  // A parenthetical is not part of the blank's name: "Party B (Disclosing / Receiving) ______" is a Party B
  // field.
  const head = line.text.slice(0, start).replace(/\([^)]*\)\s*$/, "");
  const m = LABEL_BEFORE_RE.exec(head);
  return m ? m[1].trim() : null;
}

function labelAfter(line: TextLine, end: number): string | null {
  const rest = line.text.slice(end).replace(/^[\s:.]+/, "");
  const m = /^([A-Za-z][A-Za-z'’.\- ]{1,30})/.exec(rest);
  return m ? m[1].trim() : null;
}

/**
 * Read with `textIn`, not `line.text`: a two-column block puts both captions on one baseline, and the joined
 * string ("SignatureSignature") names neither.
 */
function labelBelow(page: PageText, top: number, left: number, right: number): string | null {
  const below = page.lines
    .filter((l) => l.top >= top && overlaps(left, right, lineLeft(l), lineRight(l)))
    .sort((a, b) => a.top - b.top)[0];
  if (!below) return null;
  if (below.top - top > (below.bottom - below.top) * CAPTION_GAP) return null;
  const text = textIn(below, left, right);
  return text && text.length <= MAX_CAPTION ? text : null;
}

function push(
  out: FieldCandidate[],
  page: PageText,
  type: FieldType,
  label: string | null,
  box: { left: number; top: number; w: number; h: number },
): void {
  const rect = clampRect(
    atLeastDefaultSize(type, viewportRectToFraction(page.vw, page.vh, box)),
  );
  if (!rect) return;
  out.push({
    type,
    page: page.page,
    rect,
    required: false, // never block a signer on a guess
    label,
    role: null,
    partyHint: partyHintFromLabel(label),
    source: "heuristic",
  });
}

function fromBlanks(page: PageText, line: TextLine, out: FieldCandidate[]): void {
  BLANK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BLANK_RE.exec(line.text)) !== null) {
    const box = spanRect(line, m.index, m.index + m[0].length);
    if (!box) continue;
    const label =
      labelBefore(line, m.index) ??
      labelAfter(line, m.index + m[0].length) ??
      labelBelow(page, line.bottom, box.left, box.left + box.w);
    const type = label ? (inferType(label) ?? "text") : "text";
    // The blank's own box is the field: the author drew that width, and its top is the text baseline.
    push(out, page, type, label, box);
  }
}

/**
 * The same mark is also drawn as a section divider and a table gridline. One test tells them apart: there must
 * be room above the rule to write in, at least the field's own height. Width and spacing do not separate them.
 * A blank captioned from above reads as a divider and is skipped, deliberately: better than a signature box on
 * every line.
 */
function fromRules(page: PageText, out: FieldCandidate[]): void {
  for (const rule of page.rules) {
    const right = rightOf(rule);
    // A gridline is crossed by the table's vertical rules. The room-to-write test below misses a tall table row.
    const crossed = page.verticals.some(
      (v) =>
        overlaps(rule.left, right, v.left - CROSS_TOLERANCE, rightOf(v) + CROSS_TOLERANCE) &&
        overlaps(rule.top - CROSS_TOLERANCE, rule.top + CROSS_TOLERANCE, v.top, v.top + v.h),
    );
    if (crossed) continue;

    const label = labelBelow(page, rule.top, rule.left, right);
    if (!label) continue;
    const type = inferType(label) ?? "text";
    // The field's bottom edge is the line, and it rises into the space above.
    const h = defaultSizeFor(type).h * page.vh;
    const above = page.lines
      .filter((l) => l.bottom <= rule.top && overlaps(rule.left, right, lineLeft(l), lineRight(l)))
      .sort((a, b) => b.bottom - a.bottom)[0];
    if (above && rule.top - above.bottom < h) continue;
    push(out, page, type, label, { left: rule.left, top: rule.top - h, w: rule.w, h });
  }
}

/** The sentence to its right is the label, and the box's own geometry is the field. */
function fromBoxes(page: PageText, out: FieldCandidate[]): void {
  for (const box of page.boxes) {
    const beside = page.lines.find((l) => overlaps(box.top, box.top + box.h, l.top, l.bottom));
    if (!beside) continue;
    const label = textIn(beside, rightOf(box), page.vw);
    if (!label) continue;
    push(out, page, "checkbox", label, box);
  }
}

/** The text after the glyph is the label, and the glyph's own box is the field. */
function fromCheckboxGlyphs(page: PageText, line: TextLine, out: FieldCandidate[]): void {
  CHECKBOX_GLYPHS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHECKBOX_GLYPHS.exec(line.text)) !== null) {
    const box = spanRect(line, m.index, m.index + m[0].length);
    if (!box) continue;
    const label = line.text.slice(m.index + m[0].length).replace(/^[\s:.\-]+/, "").trim();
    if (!label) continue;
    push(out, page, "checkbox", label, box);
  }
}

function fromTrailingLabel(page: PageText, line: TextLine, out: FieldCandidate[]): void {
  const m = TRAILING_LABEL_RE.exec(line.text);
  if (!m) return;
  const type = inferType(m[1]);
  if (!type) return;
  const box = spanRect(line, m.index, line.text.length);
  if (!box) return;
  // The one field grown into empty space rather than onto a mark, so the one with a width cap.
  const left = box.left + box.w + box.h * 0.3;
  const width = Math.min(Math.max(0, page.vw * 0.95 - left), MAX_GUESS_W * page.vw);
  if (width <= 0) return;
  push(out, page, type, m[1].trim(), { left, top: box.top, w: width, h: box.h });
}

export function detectHeuristicFields(page: PageText): FieldCandidate[] {
  const out: FieldCandidate[] = [];
  fromRules(page, out);
  fromBoxes(page, out);
  for (const line of page.lines) {
    const before = out.length;
    fromCheckboxGlyphs(page, line, out);
    fromBlanks(page, line, out);
    // Only when the line has no blank of its own: "Signature: ______" is one field, not two.
    if (out.length === before) fromTrailingLabel(page, line, out);
  }
  assignColumnPartyHints(out);
  return out;
}
