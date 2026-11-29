import { defaultSizeFor, type FieldType } from "@/lib/documents/field-types";
import type { FracRect } from "@/lib/seal/transform";

/**
 * One proposed field, before it is assigned to a signer and written. Every
 * detector (acroform, tags, heuristics) emits this shape; detect.ts merges
 * and ranks them, apply.ts turns the survivors into rows.
 */
export interface FieldCandidate {
  type: FieldType;
  /** 1-based, matching the fields table. */
  page: number;
  rect: FracRect;
  required: boolean;
  label: string | null;
  /** Dropdown and radio candidates only: the choices read from the source. */
  options?: string[];
  /** Role hint from a tag's `role=` — resolved against signers in apply.ts. */
  role: string | null;
  /**
   * A heuristic guess at which PARTY (not which named signer) this field
   * belongs to, when the document itself draws the distinction but no
   * explicit `role=` names anyone: either recognisable party vocabulary in
   * the label ("Party A", "Buyer", ...) or a column position within a
   * repeated block of same-shaped fields (a two-signer signature block).
   * Two candidates that share a partyHint belong to the same party; two
   * that differ belong to different ones. Never set for acroform/tag
   * candidates — a tag's `role=` already says this explicitly.
   */
  partyHint?: string | null;
  source: CandidateSource;
}

export type CandidateSource = "acroform" | "tag" | "heuristic";

/**
 * Precedence when two candidates land on the same spot. A widget the author
 * actually drew beats a tag they typed, which beats a shape we guessed at.
 */
export const SOURCE_RANK: Record<CandidateSource, number> = {
  acroform: 3,
  tag: 2,
  heuristic: 1,
};

/**
 * Field type from a human label ("Signature:", "Date signed", "E-mail").
 *
 * ORDER IS THE RULE, because contract labels overlap: "Date signed" is a
 * date, not a signature, and "Email dated" is an email, not a date. Each
 * test therefore runs from most-specific qualifier to least:
 *
 *   email → date → signature → initials → name → checkbox
 *
 * The vocabulary covers English, French and German: a UK/EU contract is as
 * likely to say "Unterschrift" or "Signez ici" as "Signature", and a label
 * nobody recognises costs a field its type. Labels are compared with their
 * diacritics stripped, so one ASCII pattern matches "signé" and "signe",
 * "prénom" and "prenom" — cheaper and less brittle than accented character
 * classes next to `\b`, which is ASCII-only and does not break where the
 * eye expects it to.
 *
 * Returns null when nothing is recognisable — the callers treat that as
 * "leave it alone", never as "guess text".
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

/**
 * Grow a detected box up to the builder's default size for its type. A tag
 * or a label is as tall as its text — a 9pt signature box is unusable — so
 * the detected origin is kept and the box is only ever enlarged, never
 * shrunk below what the author drew.
 */
export function atLeastDefaultSize(type: FieldType, rect: FracRect): FracRect {
  const def = defaultSizeFor(type);
  return {
    x: rect.x,
    y: rect.y,
    w: Math.max(rect.w, def.w),
    h: Math.max(rect.h, def.h),
  };
}
