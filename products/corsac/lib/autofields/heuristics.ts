import { defaultSizeFor, type FieldType } from "@/lib/documents/field-types";
import { atLeastDefaultSize, inferType, type FieldCandidate } from "./candidate";
import { clampRect, viewportRectToFraction } from "./geometry";
import { spanRect, textIn, type PageText, type TextLine } from "./text";
import type { VecRect } from "./vector";

/**
 * Source 3 of 3: shape-guessing on paper with no widgets and no tags.
 *
 * This is the least reliable detector by construction, and it is treated
 * that way: detect.ts only runs it on pages where the other two found
 * NOTHING, its output always loses a precedence tie, and everything it
 * places is optional — a guessed box must never block a signer from
 * finishing a document.
 *
 * Four signals:
 *
 *   1. A run of four or more underscores — the drawn blank of a printed
 *      form, typed.
 *   2. A drawn RULE (vector.ts) with a caption under it — the same blank,
 *      drawn rather than typed, which is how most generated contracts set
 *      a signature block. See `fromRules` for how a blank is told from a
 *      section divider.
 *   3. A drawn tick BOX with a sentence beside it, or the same box typed
 *      as a glyph (☐, □) — the acknowledgement checkbox of a printed form.
 *   4. A recognisable label followed by a colon with nothing after it —
 *      "Signature:" at the end of a line. The field goes in the empty
 *      space to its right.
 *
 * Every one of them needs a LABEL before it will place anything: the label
 * is the only evidence that a mark on the page is a place to sign rather
 * than decoration, and a wrong signature box is worse than none.
 */

/** Four or more underscores, optionally broken by spaces, as one blank. */
const BLANK_RE = /_(?:[_\s]*_)?_{2,}/g;
/**
 * A label at the end of a run of text. The colon is optional because a
 * printed blank is captioned both ways as often as not — "Effective date
 * ______" is not rarer than "Effective date: ______".
 */
const LABEL_BEFORE_RE = /([A-Za-z][A-Za-z'’.\- ]{1,30}?)\s*:?\s*$/;
/**
 * A label that ENDS a line with no blank after it. Here the colon is
 * mandatory: without it every sentence in the document ends in a label and
 * the page fills with fields.
 */
const TRAILING_LABEL_RE = /([A-Za-z][A-Za-z'’.\- ]{1,30}?)\s*:\s*$/;

/** Widest a guessed box may grow into empty space, as a page fraction. */
const MAX_GUESS_W = 0.35;

/**
 * A tick box typed as a character rather than drawn. Generated PDFs use
 * these as often as they draw a square, and they carry no vector mark at
 * all — the glyph IS the box.
 */
const CHECKBOX_GLYPHS = /[\u2610\u2611\u2612\u25A1\u25A2\u2751\u2752]/g;

/** Longest run of text still readable as a caption rather than a sentence. */
const MAX_CAPTION = 40;

/**
 * Vocabulary that names one side of a multi-party agreement. When a label
 * matches, the page has already told us which party a field belongs to —
 * "Party A" and "Party B" are never the same party, however many signers
 * end up assigned to them (apply.ts resolves that). Checked case- and
 * accent-insensitively, same as `inferType`.
 */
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
 * A repeated shape (same type, same label) sitting at more than one x on a
 * page is a repeated per-party block — most commonly a two-column signature
 * block, where both columns are captioned identically ("Signature" /
 * "Signature") and only position tells them apart. Only candidates with no
 * label-based party hint are eligible: a label that already names a party
 * ("Party A"/"Party B") is a stronger, position-independent signal and
 * takes precedence.
 *
 * The emitted hint carries the page and the column index alone (not the
 * type or label), so the left column of EVERY repeated block on the page —
 * signature, full name, title, date — collapses to the same hint and
 * therefore the same party once apply.ts resolves it.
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

/**
 * How close a caption must sit to its rule, as a multiple of the caption's
 * own height. A caption hugs the line it names; the next paragraph does not.
 */
const CAPTION_GAP = 1.5;

/** Slack, in px, when asking whether two rules touch. */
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

/** Label text sitting immediately left of `start` on the line. */
function labelBefore(line: TextLine, start: number): string | null {
  // A parenthetical qualifier is not part of the name of the blank:
  // "Party B (Disclosing / Receiving) ______" is a Party B field.
  const head = line.text.slice(0, start).replace(/\([^)]*\)\s*$/, "");
  const m = LABEL_BEFORE_RE.exec(head);
  return m ? m[1].trim() : null;
}

/** Label text sitting immediately right of `end`, up to the next blank. */
function labelAfter(line: TextLine, end: number): string | null {
  const rest = line.text.slice(end).replace(/^[\s:.]+/, "");
  const m = /^([A-Za-z][A-Za-z'’.\- ]{1,30})/.exec(rest);
  return m ? m[1].trim() : null;
}

/**
 * The caption under a blank — the line below, when it is short, close, and
 * horizontally overlaps it. "____________ / Authorised signatory".
 *
 * The caption is read with `textIn`, not `line.text`: a two-column
 * signature block puts Party A's and Party B's captions on one baseline,
 * and the joined string ("SignatureSignature") names neither of them.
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

/** Blanks: `______` runs, typed on the line. */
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
    // The blank's own box is the field: the author drew that width, and its
    // top sits on the text baseline, which is where a signature belongs.
    push(out, page, type, label, box);
  }
}

/**
 * Drawn rules: the same printed blank, as a vector mark rather than typed
 * underscores. This is how a generated contract sets a signature block, so
 * it is the single most valuable signal on the page — and the easiest to
 * get wrong, because the identical mark is also drawn as a section divider
 * and as the gridline of a table.
 *
 * One test separates all three, and it is the literal meaning of a blank:
 * THERE MUST BE ROOM ABOVE THE RULE TO WRITE IN. The field's own height is
 * the measure — you cannot sign in less space than the signature box needs
 * — so the clear gap above the rule has to be at least that tall.
 *
 * A divider fails it because it hugs the heading it underlines. A table
 * gridline fails it because the row above is packed with cell text. A
 * signature line passes because the whole point of the layout is the empty
 * band over the rule. Width does not separate them and neither does
 * spacing: a table row and a signature row are the same shape.
 *
 * One consequence is deliberate: a blank captioned from ABOVE ("Signature"
 * on one line, the rule under it) reads as a divider and is skipped. That
 * loses a field on an uncommon layout rather than placing a signature box
 * on every horizontal line in the document.
 */
function fromRules(page: PageText, out: FieldCandidate[]): void {
  for (const rule of page.rules) {
    const right = rightOf(rule);
    // A bordered table's gridline is crossed by the table's own vertical
    // rules. That stays true however tall the row is, which the room-to-
    // write test below does not: a roomy table cell passes that one.
    const crossed = page.verticals.some(
      (v) =>
        overlaps(rule.left, right, v.left - CROSS_TOLERANCE, rightOf(v) + CROSS_TOLERANCE) &&
        overlaps(rule.top - CROSS_TOLERANCE, rule.top + CROSS_TOLERANCE, v.top, v.top + v.h),
    );
    if (crossed) continue;

    const label = labelBelow(page, rule.top, rule.left, right);
    if (!label) continue;
    const type = inferType(label) ?? "text";
    // The field sits ON the rule: its bottom edge is the line, and it rises
    // into the space above, which is where a signer writes.
    const h = defaultSizeFor(type).h * page.vh;
    const above = page.lines
      .filter((l) => l.bottom <= rule.top && overlaps(rule.left, right, lineLeft(l), lineRight(l)))
      .sort((a, b) => b.bottom - a.bottom)[0];
    if (above && rule.top - above.bottom < h) continue;
    push(out, page, type, label, { left: rule.left, top: rule.top - h, w: rule.w, h });
  }
}

/**
 * Drawn tick boxes: a small outlined square with a sentence beside it. The
 * sentence to its right is the label, and the box's own geometry is the
 * field — the author already sized it for a tick.
 */
function fromBoxes(page: PageText, out: FieldCandidate[]): void {
  for (const box of page.boxes) {
    const beside = page.lines.find((l) => overlaps(box.top, box.top + box.h, l.top, l.bottom));
    if (!beside) continue;
    const label = textIn(beside, rightOf(box), page.vw);
    if (!label) continue;
    push(out, page, "checkbox", label, box);
  }
}

/**
 * Tick boxes typed as a glyph: "☐ I confirm ...". The text after the glyph
 * on its line is the label, and the glyph's own box is the field.
 */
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

/** Trailing labels: "Signature:" with the rest of the line empty. */
function fromTrailingLabel(page: PageText, line: TextLine, out: FieldCandidate[]): void {
  const m = TRAILING_LABEL_RE.exec(line.text);
  if (!m) return;
  const type = inferType(m[1]);
  if (!type) return;
  const box = spanRect(line, m.index, line.text.length);
  if (!box) return;
  // Place to the right of the colon, in whatever space is left on the page.
  // This is the one field grown into empty space rather than onto a mark the
  // author drew, so it is the one field with a width cap.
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
    // Only read a trailing label when the line has no blank of its own —
    // "Signature: ______" is one field, not two.
    if (out.length === before) fromTrailingLabel(page, line, out);
  }
  assignColumnPartyHints(out);
  return out;
}
