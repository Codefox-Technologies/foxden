import { DEN, MACHINE, PRODUCT_ACCENTS } from "@codefox/shared/email/brand-tokens.ts";
import { FONT_BODY, FONT_DISPLAY, mixHex, productEmailBrand, resolveEmailBrand, type EmailBrand } from "@codefox/shared/email/shell.ts";

/**
 * Every colour is a token the suite already measured, the company's own accent, or mixed from those: nothing here is
 * a new hex. Client-safe.
 */

/** Frozen at its own value, so a company's pages and emails never follow Growth's accent. */
export const CONTENT_GREEN = { fill: "#23744A", ink: "#23744A", dark: "#9FE0B6" } as const;

export const ACCENTS = {
  brand: { label: "Company colour" },
  green: { label: "Green", fill: CONTENT_GREEN.fill },
  teal: { label: "Teal", fill: PRODUCT_ACCENTS.library.fill },
  blue: { label: "Blue", fill: PRODUCT_ACCENTS.recall.fill },
  indigo: { label: "Indigo", fill: PRODUCT_ACCENTS.fennec.fill },
  plum: { label: "Plum", fill: PRODUCT_ACCENTS.communications.fill },
  terracotta: { label: "Terracotta", fill: PRODUCT_ACCENTS.pampas.fill },
  olive: { label: "Olive", fill: PRODUCT_ACCENTS.cape.fill },
  ink: { label: "Ink", fill: DEN.ink },
} as const;
export type AccentId = keyof typeof ACCENTS;
export const ACCENT_IDS = Object.keys(ACCENTS) as AccentId[];

export const BACKGROUNDS = {
  paper: { label: "Paper" },
  white: { label: "White" },
  tint: { label: "A wash of the accent" },
} as const;
export type BackgroundId = keyof typeof BACKGROUNDS;
export const BACKGROUND_IDS = Object.keys(BACKGROUNDS) as BackgroundId[];

export const WIDTHS = [560, 600, 640] as const;
export type EmailWidth = (typeof WIDTHS)[number];
export const WIDTH_LABELS: Record<EmailWidth, string> = { 560: "Narrow", 600: "Standard", 640: "Wide" };

export const TYPE = {
  body: 16,
  bodyLine: 1.6,
  h1: 28,
  h2: 21,
  headingLine: 1.3,
  quote: 19,
  small: 14,
  footer: 13,
  button: 16,
} as const;
export const FONTS = { body: FONT_BODY, display: FONT_DISPLAY } as const;

export const SPACE = { cardX: 40, cardY: 36, cardXPhone: 22, cardYPhone: 28, radius: 12, block: 18, paragraph: 14, indent: 24, item: 6, columnGap: 24 } as const;
export const SPACER_HEIGHTS = { small: 12, medium: 28, large: 56 } as const;
export type SpacerSize = keyof typeof SPACER_HEIGHTS;

export interface Scheme {
  ground: string;
  surface: string;
  ink: string;
  muted: string;
  border: string;
  link: string;
  footer: string;
}

export interface EmailPalette {
  light: Scheme;
  dark: Scheme;
  accent: string;
  onAccent: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** `companyAccent` null when the company has set none. */
export function accentFill(id: AccentId, companyAccent: string | null): string {
  if (id === "brand") return companyAccent && HEX.test(companyAccent) ? companyAccent.toUpperCase() : CONTENT_GREEN.fill;
  return ACCENTS[id].fill;
}

/** Whatever the company did not set is never Growth's. */
export function contentEmailBrand(name: string): EmailBrand {
  return { ...productEmailBrand("growth", { name, look: "paper" }), accent: CONTENT_GREEN.fill, link: CONTENT_GREEN.ink, eyebrow: CONTENT_GREEN.ink };
}

export function paletteFor(choice: { accent: AccentId; background: BackgroundId }, companyAccent: string | null): EmailPalette {
  const brand = resolveEmailBrand({ accent: accentFill(choice.accent, companyAccent) }, contentEmailBrand(""));
  const ground = choice.background === "white" ? DEN.surface : choice.background === "tint" ? mixHex(brand.accent, DEN.surface, 0.92) : DEN.ground;
  const darkGround = mixHex(DEN.ink, MACHINE.ink, 0.6);
  return {
    accent: brand.accent,
    onAccent: brand.onAccent,
    light: {
      ground,
      surface: DEN.surface,
      ink: DEN.ink,
      muted: DEN.muted,
      border: DEN.border,
      link: brand.link,
      footer: DEN.muted,
    },
    dark: {
      ground: darkGround,
      surface: DEN.ink,
      ink: DEN.ground,
      muted: mixHex(DEN.ground, DEN.ink, 0.38),
      border: mixHex(DEN.ink, DEN.ground, 0.16),
      link: mixHex(brand.accent, DEN.surface, 0.5),
      footer: mixHex(DEN.ground, DEN.ink, 0.42),
    },
  };
}
