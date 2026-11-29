import { PDFDocument } from "@cantoo/pdf-lib";
import type { FracRect } from "@/lib/seal/transform";
import { detectAcroFormFields } from "./acroform";
import { SOURCE_RANK, type CandidateSource, type FieldCandidate } from "./candidate";
import { iou } from "./geometry";
import { detectHeuristicFields } from "./heuristics";
import { detectTagFields } from "./tags";
import { extractPageText } from "./text";

/**
 * Auto field detection: the three sources, merged.
 *
 * Precedence is acroform > tag > heuristic (candidate.ts SOURCE_RANK), and
 * two rules keep the guessy source from polluting a well-authored document:
 *
 *   1. Heuristics run only on pages where acroform and tags found nothing.
 *      A page with real widgets is already authored; guessing alongside
 *      them produces duplicates the user then has to delete one by one.
 *   2. Overlapping candidates collapse to the highest-ranked one. Overlap
 *      is IoU > 0.2 — loose enough to catch a tag sitting inside the widget
 *      it describes, tight enough to keep two adjacent initials boxes.
 *
 * Reading only: nothing here mutates the PDF (see tags.ts on why the source
 * bytes are untouchable).
 */

export const OVERLAP_IOU = 0.2;

export interface DetectionSummary {
  acroform: number;
  tag: number;
  heuristic: number;
  /** Widgets recognised but unrepresentable (dropdowns, radio groups). */
  skipped: string[];
}

export interface DetectionResult {
  candidates: FieldCandidate[];
  summary: DetectionSummary;
}

/**
 * Drop any candidate that overlaps an already-accepted one. Input must be
 * pre-sorted best-first; ties are broken by page order so the result is
 * deterministic for the same document.
 */
export function dedupe(sorted: FieldCandidate[]): FieldCandidate[] {
  const kept: FieldCandidate[] = [];
  for (const c of sorted) {
    const clash = kept.some((k) => k.page === c.page && iou(k.rect, c.rect) > OVERLAP_IOU);
    if (!clash) kept.push(c);
  }
  return kept;
}

function rank(c: FieldCandidate): number {
  return SOURCE_RANK[c.source as CandidateSource];
}

/** Reading order within a page: top to bottom, then left to right. */
function readingOrder(a: FieldCandidate, b: FieldCandidate): number {
  return a.page - b.page || a.rect.y - b.rect.y || a.rect.x - b.rect.x;
}

export async function detectFields(bytes: Buffer): Promise<DetectionResult> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const { candidates: acro, skipped } = detectAcroFormFields(doc);

  const pages = await extractPageText(bytes);
  const tags = detectTagFields(pages);

  // Rule 1: heuristics only where the authored sources came up empty.
  const authored = new Set<number>([...acro, ...tags].map((c) => c.page));
  const guesses = pages
    .filter((p) => !authored.has(p.page))
    .flatMap((p) => detectHeuristicFields(p));

  // Rule 2: rank-first dedupe, then hand back in reading order so the
  // builder's list and the tab order down the page agree.
  const all = [...acro, ...tags, ...guesses].sort(
    (a, b) => rank(b) - rank(a) || readingOrder(a, b),
  );
  const candidates = dedupe(all).sort(readingOrder);

  const count = (s: CandidateSource) => candidates.filter((c) => c.source === s).length;
  return {
    candidates,
    summary: {
      acroform: count("acroform"),
      tag: count("tag"),
      heuristic: count("heuristic"),
      skipped,
    },
  };
}

/** Re-exported for apply.ts's "does this already exist" check. */
export type { FracRect };
