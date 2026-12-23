import { defaultSizeFor, type FieldType } from "@/lib/documents/field-types";
import type { FracRect } from "@/lib/seal/transform";

export interface FieldCandidate {
  type: FieldType;
  /** 1-based, matching the fields table. */
  page: number;
  rect: FracRect;
  required: boolean;
  label: string | null;
  /** Dropdown and radio candidates only: the choices read from the source. */
  options?: string[];
  /** From a tag's `role=`; resolved against signers in apply.ts. */
  role: string | null;
  /**
   * Which party, not which signer: from party words in the label ("Party A", "Buyer") or the column within a
   * repeated block. Candidates that share a hint belong to one party. Never set for acroform or tag candidates.
   */
  partyHint?: string | null;
  source: CandidateSource;
}

export type CandidateSource = "acroform" | "tag" | "heuristic";

/** On one spot, a widget the author drew beats a tag they typed, which beats a guess. */
export const SOURCE_RANK: Record<CandidateSource, number> = {
  acroform: 3,
  tag: 2,
  heuristic: 1,
};

/**
 * The order is the rule, because labels overlap: "Date signed" is a date, not a signature, and "Email dated"
 * is an email. Labels are compared without diacritics (English, French and German), because `\b` is
 * ASCII-only. Null means "leave it alone", never "guess text".
 */
export function inferType(label: string): FieldType | null {
  const s = label
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  if (/\b(e-?mail|courriel)\b/.test(s)) return "email";
  if (/\b(date|dates|dated|d\.o\.b|datum|fait le|signe le)\b/.test(s)) return "date";
  // Word-bounded so "design" and "assignee" do not read as signatures.
  if (
    /\b(sign|signs|signed|signing|signature|signatures|signatory|signatories|autograph)\b/.test(s) ||
    /\b(sign here|signez ici|signer ici|unterschrift|unterschreiben|unterzeichnen)\b/.test(s)
  )
    return "signature";
  if (/\b(initials?|paraphes?|kurzel)\b/.test(s)) return "initials";
  if (/\b(name|nom|prenom|vorname|nachname)\b/.test(s)) return "name";
  if (
    /\b(check|tick|agree|accept|consent|cocher|zustimmen|akzeptieren|einverstanden)\b/.test(s)
  )
    return "checkbox";
  return null;
}

/** The box is only ever enlarged, never shrunk below what the author drew. */
export function atLeastDefaultSize(type: FieldType, rect: FracRect): FracRect {
  const def = defaultSizeFor(type);
  return {
    x: rect.x,
    y: rect.y,
    w: Math.max(rect.w, def.w),
    h: Math.max(rect.h, def.h),
  };
}
