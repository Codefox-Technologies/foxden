import type { MergeField } from "./definition";

/**
 * A field with no value and no fallback is answered as missing, so a step that needs a line nobody wrote waits rather
 * than goes with a gap. Client-safe.
 */
export type MergeValues = Partial<Record<MergeField, string | null>>;

export function fillFields(text: string, values: MergeValues): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = text.replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi, (_m, name: string, fallback: string | undefined) => {
    const field = name.toLowerCase() as MergeField;
    const value = values[field];
    if (value !== undefined && value !== null && value.trim() !== "") return value;
    if (fallback !== undefined) return fallback.trim();
    missing.push(field);
    return "";
  });
  return { text: out, missing: [...new Set(missing)] };
}
