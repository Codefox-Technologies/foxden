/**
 * What a label becomes when it is added to a list. Pure and client-safe, so the editors and the services
 * make the same value. The value is permanent (records, filters, reports and history key on it): made
 * once, it never follows a rename. A label with nothing in a-z or 0-9 slugs to nothing and takes the next
 * free `opt_<n>`, `stage_<n>` or `field_<n>`.
 */

/** What `field_options.value` and the registry's lists accept. */
const MAX_LENGTH = 40;

export type SlugPrefix = "opt" | "stage" | "field";

/** "Trade Show" is trade_show, "Événement" is evenement, "معرض" is "". */
export function toSlug(label: string): string {
  return (
    label
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, MAX_LENGTH)
      // Cutting at forty can leave a word break at the end.
      .replace(/_+$/, "")
  );
}

/**
 * `base` when free, else `base_2`, `base_3`, or `<prefix>_1` when the label slugged to nothing. Two labels
 * that slug alike are two values, so the second is suffixed rather than refused. Never longer than forty
 * characters.
 */
export function nextFreeSlug(base: string, taken: Iterable<string>, prefix: SlugPrefix): string {
  const used = new Set(taken);
  if (base && !used.has(base)) return base;
  const stem = base || prefix;
  for (let n = base ? 2 : 1; ; n++) {
    const tail = `_${n}`;
    const slug = `${stem.slice(0, MAX_LENGTH - tail.length).replace(/_+$/, "")}${tail}`;
    if (!used.has(slug)) return slug;
  }
}

type Named = { value: string; label: string; archived?: boolean };

/** The value it would be added as, or the row it repeats. */
export type Addition = { label: string; value: string } | { label: string; existing: Named };

/** As a repeat is judged: whatever their case, spacing or Unicode form. */
const wordsOf = (label: string) => label.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A label already there (the same words in any case, spacing or Unicode form, or exactly a stored value)
 * names that row instead of becoming `rung_2`, so an agent retrying a create does not add it twice.
 * Archived rows count: their values are still on records.
 */
export function planAdditions(labels: readonly string[], rows: readonly Named[], prefix: SlugPrefix): Addition[] {
  const seen: Named[] = [...rows];
  const plan: Addition[] = [];
  for (const line of labels) {
    const label = line.trim();
    if (!label) continue;
    const words = wordsOf(label);
    const existing = seen.find((row) => wordsOf(row.label) === words || row.value === words);
    if (existing) {
      plan.push({ label, existing });
      continue;
    }
    const value = nextFreeSlug(
      toSlug(label),
      seen.map((row) => row.value),
      prefix,
    );
    seen.push({ value, label });
    plan.push({ label, value });
  }
  return plan;
}
