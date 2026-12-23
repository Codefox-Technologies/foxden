// No imports on purpose: client components use this, so it must not pull the server-only service graph into a
// client chunk.
export const FIELD_TYPES = [
  "signature", "initials", "date", "name", "email", "text", "checkbox",
  "dropdown", "radio",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/**
 * The value is one of a sender-set list (`fields.options`). A radio group is one field rendering its options,
 * not one per box: a field is the unit of value, evidence and `required` everywhere else.
 */
const CHOICE_TYPES = ["dropdown", "radio"] as const;
export function isChoiceType(type: string): boolean {
  return (CHOICE_TYPES as readonly string[]).includes(type);
}

export const DEFAULT_CHOICE_OPTIONS = ["Option 1", "Option 2"] as const;

export const MAX_FIELD_OPTIONS = 50;
export const MAX_OPTION_CHARS = 100;

/**
 * 1 to 50 options, each 1 to 100 characters after trimming, no duplicates. Returns the trimmed list, or the
 * reason it is refused.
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
 * The value is copied into the `field_completed` audit payload and hashed, so an unbounded value would be an
 * unbounded row in the evidence chain.
 */
export const MAX_FIELD_VALUE_CHARS = 500;

/** Fractions of the page. The builder and the field detector both size with this. */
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
