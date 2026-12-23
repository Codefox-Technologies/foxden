import { pickForContact, type LanguagesOn } from "@/lib/languages/pick";

/**
 * Chosen once from what was frozen; never translated in flight. A leaf, so the send's renderer reads it without the
 * translations' screens and tools.
 */
export function riding(frozen: { languages?: LanguagesOn; translations?: Record<string, unknown> }, contact: { language?: string | null }): string | null {
  if (!frozen.languages || !frozen.translations) return null;
  const pick = pickForContact({ language: contact.language ?? null }, frozen.languages);
  return frozen.translations[pick] ? pick : null;
}
