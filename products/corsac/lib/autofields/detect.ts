import { PDFDocument } from "@cantoo/pdf-lib";
import { detectAcroFormFields } from "./acroform";
import { SOURCE_RANK, type CandidateSource, type FieldCandidate } from "./candidate";
import { iou } from "./geometry";
import { detectHeuristicFields } from "./heuristics";
import { detectTagFields } from "./tags";
import { extractPageText } from "./text";

/**
 * Heuristics run only on pages where acroform and tags found nothing: guessing beside real widgets makes
 * duplicates. Overlapping candidates collapse to the highest-ranked one. IoU 0.2 catches a tag inside the
 * widget it describes and keeps two adjacent initials boxes. Nothing here may change the PDF (see tags.ts).
 */

export const OVERLAP_IOU = 0.2;

export interface DetectionSummary {
  acroform: number;
  tag: number;
  heuristic: number;
  skipped: string[];
}

interface DetectionResult {
  candidates: FieldCandidate[];
  summary: DetectionSummary;
}

/** Input must be sorted best first; ties break by page order, so the result is deterministic. */
function dedupe(sorted: FieldCandidate[]): FieldCandidate[] {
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

function readingOrder(a: FieldCandidate, b: FieldCandidate): number {
  return a.page - b.page || a.rect.y - b.rect.y || a.rect.x - b.rect.x;
}

export async function detectFields(bytes: Buffer): Promise<DetectionResult> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const { candidates: acro, skipped } = detectAcroFormFields(doc);

  const pages = await extractPageText(bytes);
  const tags = detectTagFields(pages);

  const authored = new Set<number>([...acro, ...tags].map((c) => c.page));
  const guesses = pages
    .filter((p) => !authored.has(p.page))
    .flatMap((p) => detectHeuristicFields(p));

  // Back in reading order, so the builder's list and the tab order down the page agree.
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
