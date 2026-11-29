/**
 * The value, stage slug or field key a label becomes when somebody adds it to
 * a list. Pure and client-safe: the editors preview it as the label is typed
 * ("Trade Show → trade_show") and refuse a repeat before the server sees it,
 * and the services make the same value from the same label.
 *
 * The value is permanent (records, filters, reports and history key on it),
 * while the label can be renamed at will. So it is made once, from the first
 * label, and never follows a rename.
 *
 * Accents fold rather than vanish ("Événement" → evenement), which the
 * registry's comma lists (`optionList`, registry.ts) never did. A label with
 * nothing in a–z or 0–9 (Arabic, Greek, emoji) slugs to nothing at all, and
 * takes the next free `opt_<n>`, `stage_<n>` or `field_<n>` instead.
 */

/** The longest a value may be: what `field_options.value` and the registry's lists accept. */
const MAX_LENGTH = 40;

export type SlugPrefix = "opt" | "stage" | "field";

/** "Trade Show" → trade_show; "Événement" → evenement; "معرض" → "". */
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
 * `base` when nothing on the list has it; otherwise `base_2`, `base_3`…, and
 * `<prefix>_1`, `<prefix>_2`… when the label slugged to nothing. Two different
 * labels that slug alike ("Trade-show", "Trade show") are two values, so the
 * second is suffixed rather than refused. Never longer than forty characters.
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

/** One typed line: the value it would be added as, or the row it repeats. */
export type Addition = { label: string; value: string } | { label: string; existing: Named };

/** A label's words as a repeat is judged: whatever their case, spacing or Unicode form. */
const wordsOf = (label: string) => label.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * What adding each of `labels` to a list would do, in order: blank lines are
 * dropped, and a label that is already there (the same words in any case,
 * spacing or Unicode form, such as "Trade  Show" or an "Événement" typed with
 * combining accents, or exactly a stored value) names that row instead of becoming
 * `rung_2`. That is the rule a retried create needs, so an agent whose first
 * attempt timed out does not add the same stage twice. A label repeated within
 * the lines is caught the same way. Archived rows count: their values are
 * still on records.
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
