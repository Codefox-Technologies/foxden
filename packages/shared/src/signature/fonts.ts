/**
 * Script faces for typed signatures. Ids ride the evidence trail; font binaries
 * are supplied by each consumer.
 */

export const SCRIPT_FONTS = [
  {
    id: "caveat",
    label: "Caveat",
    fallbackStack: '"Caveat", "Segoe Script", "Bradley Hand", cursive',
  },
  {
    id: "dancing-script",
    label: "Dancing Script",
    fallbackStack: '"Dancing Script", "Snell Roundhand", "Apple Chancery", cursive',
  },
  {
    id: "great-vibes",
    label: "Great Vibes",
    fallbackStack: '"Great Vibes", "Edwardian Script ITC", "Zapfino", cursive',
  },
] as const;

export type ScriptFontId = (typeof SCRIPT_FONTS)[number]["id"];

export const DEFAULT_SCRIPT_FONT: ScriptFontId = SCRIPT_FONTS[0].id;
