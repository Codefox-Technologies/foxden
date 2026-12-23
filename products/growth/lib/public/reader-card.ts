/**
 * The company card every public page wears, drawn in two places that must match: `.growth-signup-card` in
 * `app/globals.css`, and `renderNotice` in `lib/pages/render.ts`, which builds it from these numbers.
 */
export const READER_CARD = {
  width: 480,
  phone: 480,
  accentTop: 4,
  gap: { px: 16, token: "--fx-space-4" },
  padding: [
    { px: 32, token: "--fx-space-8" },
    { px: 32, token: "--fx-space-8" },
    { px: 24, token: "--fx-space-6" },
  ],
  phonePadding: [
    { px: 24, token: "--fx-space-6" },
    { px: 20, token: "--fx-space-5" },
    { px: 20, token: "--fx-space-5" },
  ],
  logo: 32,
  initial: 28,
} as const;

export const cardPadding = (p: typeof READER_CARD.padding | typeof READER_CARD.phonePadding) => p.map((x) => `${x.px}px`).join(" ");
