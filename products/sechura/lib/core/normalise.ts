/**
 * The one text normaliser: NFKC, case fold, NFD, strip ONLY the combining-diacritic blocks, NFC. Other
 * marks (Indic vowel signs, kana voicing) are kept. Every normalised column and every comparison operand
 * goes through it.
 */
const DIACRITICS = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯️]/g;

export function normalise(text: string): string {
  const folded = text.normalize("NFKC").toLowerCase().toUpperCase().toLowerCase().replace(/ς/g, "σ");
  return folded.normalize("NFD").replace(DIACRITICS, "").normalize("NFC");
}

export const V_NORM_MAX = 600;

/** Clamped to V_NORM_MAX code points (btree row-size limit). */
export function normaliseForIndex(text: string): string {
  const n = normalise(text);
  const cps = Array.from(n);
  return cps.length > V_NORM_MAX ? cps.slice(0, V_NORM_MAX).join("") : n;
}
