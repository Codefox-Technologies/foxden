// Dependency-free on purpose: client components (the builder palette) import
// this value, so it must not drag the server-only service graph into a
// client chunk. lib/documents/fields re-exports it for server callers.
export const FIELD_TYPES = [
  "signature", "initials", "date", "name", "email", "text", "checkbox",
  "dropdown", "radio",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/**
 * The two types whose value is one of a sender-set list (`fields.options`).
 * A radio group is ONE field rendering its options, not one field per box:
 * a field is the unit of value, evidence and `required` everywhere else
 * (ceremony, field_completed, presented state, seal), so a group of boxes
 * would need a group concept in every one of them.
 */
export const CHOICE_TYPES = ["dropdown", "radio"] as const;
export function isChoiceType(type: string): boolean {
  return (CHOICE_TYPES as readonly string[]).includes(type);
}

/** What the builder seeds a freshly placed choice field with, for the sender to edit. */
export const DEFAULT_CHOICE_OPTIONS = ["Option 1", "Option 2"] as const;

export const MAX_FIELD_OPTIONS = 50;
export const MAX_OPTION_CHARS = 100;

/**
 * Validate and normalise a choice list: 1 to 50 options, each 1 to 100
 * characters after trimming, no duplicates. Returns the trimmed list, or the
 * reason it is refused (one message, for a 422 or an inspector toast).
 */
export function parseFieldOptions(
  raw: unknown,
): { ok: true; options: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.some((o) => typeof o !== "string"))
    return { ok: false, error: "The options must be a list of text values." };
  const options = (raw as string[]).map((o) => o.trim());
  if (options.length < 1 || options.length > MAX_FIELD_OPTIONS)
    return { ok: false, error: `A choice field needs 1 to ${MAX_FIELD_OPTIONS} options.` };
  if (options.some((o) => o.length < 1 || o.length > MAX_OPTION_CHARS))
    return { ok: false, error: `Each option must be 1 to ${MAX_OPTION_CHARS} characters.` };
  const repeated = options.find((o, i) => options.indexOf(o) !== i);
  if (repeated !== undefined)
    return { ok: false, error: `“${repeated}” is listed twice. Each option can appear only once.` };
  return { ok: true, options };
}

/**
 * Cap on a field value a signer types. `fields.value` is unbounded `text` and
 * the same string is copied into the `field_completed` audit payload, where it
 * becomes hash-covered evidence in `canonical_bytes` — so an unbounded value is
 * an unbounded row in the evidence chain, not just a wide box on a page. 500 is
 * far above any box a builder can draw and far below anything that hurts.
 */
export const MAX_FIELD_VALUE_CHARS = 500;

/**
 * Default placement size per field type (fractions of the page). Lives here
 * rather than in the builder because the auto-field detector sizes its
 * candidates the same way — one source of truth for "how big is a signature
 * box", shared by the click-to-place path and the detected path.
 */
export function defaultSizeFor(type: FieldType): { w: number; h: number } {
  switch (type) {
    case "signature":
      return { w: 0.22, h: 0.06 };
    case "initials":
      return { w: 0.08, h: 0.05 };
    case "date":
      return { w: 0.12, h: 0.04 };
    case "checkbox":
      return { w: 0.03, h: 0.03 };
    case "name":
    case "email":
    case "text":
    case "dropdown":
      return { w: 0.2, h: 0.04 };
    case "radio":
      return { w: 0.2, h: 0.09 };
  }
}
