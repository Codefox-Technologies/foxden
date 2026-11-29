/**
 * The suite's one slug rule: lowercase, every run of anything but ASCII
 * letters and digits becomes one separator, separators trimmed from both
 * ends. Products used to write it five times, each with one small twist,
 * and every twist is a stored value (a space's slug, a form key, a section
 * anchor in a link already sent), so each is an option here rather than a
 * difference anyone may smooth over. `tests/slug.test.ts` holds each
 * product's original next to its call and fails on any input they disagree on.
 */
export interface SlugOptions {
  /** What a run of other characters becomes. Default "-". */
  separator?: "-" | "_";
  /**
   * Unicode decomposition. "before-lowercase" decomposes first, so an
   * accent's combining mark becomes a separator ("Résumé" → "re-sume").
   * "strip-marks" lowercases, decomposes and drops the marks ("resume").
   * Unset: none, so an accented letter is simply a separator.
   */
  decompose?: "before-lowercase" | "strip-marks";
  /** Drop `<tags>` and `&entities;` before separating (an authored heading). */
  stripMarkup?: boolean;
  /** Cut to this many characters after trimming. */
  maxLength?: number;
  /** After the cut, trim a separator the cut left at the end. */
  retrimAfterCut?: boolean;
  /** Returned when nothing usable is left. Default "". */
  fallback?: string;
}

export function slugify(input: string, opts: SlugOptions = {}): string {
  const sep = opts.separator ?? "-";
  let s = String(input);
  if (opts.decompose === "before-lowercase") s = s.normalize("NFKD").toLowerCase();
  else if (opts.decompose === "strip-marks") s = s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
  else s = s.toLowerCase();
  if (opts.stripMarkup) s = s.replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "");
  s = s.replace(/[^a-z0-9]+/g, sep);
  s = sep === "-" ? s.replace(/^-+|-+$/g, "") : s.replace(/^_+|_+$/g, "");
  if (opts.maxLength !== undefined) {
    s = s.slice(0, opts.maxLength);
    if (opts.retrimAfterCut) s = sep === "-" ? s.replace(/-+$/, "") : s.replace(/_+$/, "");
  }
  return s || (opts.fallback ?? "");
}
