/**
 * Every run of anything but ASCII letters and digits becomes one separator, trimmed at both ends. The options are
 * not to be smoothed over: each product's slugs are stored or in links already sent.
 */
export interface SlugOptions {
  /** What a run of other characters becomes. Default "-". */
  separator?: "-" | "_";
  /**
   * "before-lowercase" decomposes first, so a combining mark becomes a separator ("Résumé" → "re-sume").
   * "strip-marks" drops the marks ("resume"). Unset: an accented letter is a separator.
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
