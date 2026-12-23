/**
 * The languages Growth knows, by ISO 639-1 code in lower case, each with its English name and its endonym. Regions
 * (en-GB, pt-BR) are one language each. A right-to-left language needs the renderers' text direction first.
 * Client-safe: it imports nothing.
 */
export interface KnownLanguage {
  code: string;
  name: string;
  endonym: string;
}

export const KNOWN_LANGUAGES: readonly KnownLanguage[] = [
  { code: "af", name: "Afrikaans", endonym: "Afrikaans" },
  { code: "bg", name: "Bulgarian", endonym: "Български" },
  { code: "br", name: "Breton", endonym: "Brezhoneg" },
  { code: "ca", name: "Catalan", endonym: "Català" },
  { code: "cs", name: "Czech", endonym: "Čeština" },
  { code: "cy", name: "Welsh", endonym: "Cymraeg" },
  { code: "da", name: "Danish", endonym: "Dansk" },
  { code: "de", name: "German", endonym: "Deutsch" },
  { code: "el", name: "Greek", endonym: "Ελληνικά" },
  { code: "en", name: "English", endonym: "English" },
  { code: "es", name: "Spanish", endonym: "Español" },
  { code: "et", name: "Estonian", endonym: "Eesti" },
  { code: "eu", name: "Basque", endonym: "Euskara" },
  { code: "fi", name: "Finnish", endonym: "Suomi" },
  { code: "fr", name: "French", endonym: "Français" },
  { code: "ga", name: "Irish", endonym: "Gaeilge" },
  { code: "gl", name: "Galician", endonym: "Galego" },
  { code: "hi", name: "Hindi", endonym: "हिन्दी" },
  { code: "hr", name: "Croatian", endonym: "Hrvatski" },
  { code: "hu", name: "Hungarian", endonym: "Magyar" },
  { code: "id", name: "Indonesian", endonym: "Bahasa Indonesia" },
  { code: "is", name: "Icelandic", endonym: "Íslenska" },
  { code: "it", name: "Italian", endonym: "Italiano" },
  { code: "ja", name: "Japanese", endonym: "日本語" },
  { code: "ko", name: "Korean", endonym: "한국어" },
  { code: "lt", name: "Lithuanian", endonym: "Lietuvių" },
  { code: "lv", name: "Latvian", endonym: "Latviešu" },
  { code: "ms", name: "Malay", endonym: "Bahasa Melayu" },
  { code: "mt", name: "Maltese", endonym: "Malti" },
  { code: "nl", name: "Dutch", endonym: "Nederlands" },
  { code: "no", name: "Norwegian", endonym: "Norsk" },
  { code: "pl", name: "Polish", endonym: "Polski" },
  { code: "pt", name: "Portuguese", endonym: "Português" },
  { code: "ro", name: "Romanian", endonym: "Română" },
  { code: "ru", name: "Russian", endonym: "Русский" },
  { code: "sk", name: "Slovak", endonym: "Slovenčina" },
  { code: "sl", name: "Slovenian", endonym: "Slovenščina" },
  { code: "sr", name: "Serbian", endonym: "Српски" },
  { code: "sv", name: "Swedish", endonym: "Svenska" },
  { code: "sw", name: "Swahili", endonym: "Kiswahili" },
  { code: "th", name: "Thai", endonym: "ไทย" },
  { code: "tr", name: "Turkish", endonym: "Türkçe" },
  { code: "uk", name: "Ukrainian", endonym: "Українська" },
  { code: "vi", name: "Vietnamese", endonym: "Tiếng Việt" },
  { code: "zh", name: "Chinese", endonym: "中文" },
];

export const LANGUAGE_LIMITS = { on: 8, code: 2 } as const;

const BY_CODE = new Map(KNOWN_LANGUAGES.map((l) => [l.code, l]));
/** Codes browsers and lists send for a language Growth knows by another: Norwegian Bokmål and Nynorsk are Norwegian. */
const ALIASES: Readonly<Record<string, string>> = { nb: "no", nn: "no" };

export function languageLabel(code: string): string {
  const l = BY_CODE.get(code);
  if (!l) return code;
  return l.name === l.endonym ? l.name : `${l.name} (${l.endonym})`;
}

export const endonymOf = (code: string): string => BY_CODE.get(code)?.endonym ?? code;

/**
 * The code a value names, or null, never a guess: a code ("fr"), a tag with its region ("fr-CA", "FR_ca"), or a name
 * in English or in the language itself, any case.
 */
export function codeOf(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return null;
  const primary = v.split(/[-_]/)[0]!;
  const code = ALIASES[primary] ?? primary;
  if (/^[a-z]{2}$/.test(code) && BY_CODE.has(code)) return code;
  const named = KNOWN_LANGUAGES.find((l) => l.name.toLowerCase() === v || l.endonym.toLowerCase() === v);
  return named?.code ?? null;
}
