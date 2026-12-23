import { languageLabel } from "./codes";
import type { LanguagesOn } from "./pick";

export function contactLanguageWords(languages: LanguagesOn, language: string | null): string {
  if (!language) return `Not said: they get ${languageLabel(languages.default)}, the default`;
  if (language === languages.default || languages.on.includes(language)) return languageLabel(language);
  return `${languageLabel(language)}, which is not turned on: they get ${languageLabel(languages.default)} until it is`;
}

export function contactLanguageChoice(languages: LanguagesOn, language: string | null): { options: Array<{ code: string; label: string }>; defaultLabel: string } {
  const codes = [...languages.on, ...(language && !languages.on.includes(language) ? [language] : [])];
  return {
    options: codes.map((code) => ({ code, label: languageLabel(code) })),
    defaultLabel: `Not said (they get ${languageLabel(languages.default)}, the default)`,
  };
}
