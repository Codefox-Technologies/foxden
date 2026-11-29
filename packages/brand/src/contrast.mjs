// packages/brand/src/contrast.mjs
//
// WCAG 2.x relative luminance and contrast ratio: the suite's one copy. The
// brand's own gates (tests/*contrast*, chassis.test) and every product that
// measures a colour (Fennec's portal accent, Corsac's organisation accent,
// Culpeo's embed accent, Arctic's palette, Library's room look, Pampas' theme
// inspector) import it from here rather than restating it. Types:
// contrast.d.mts. Colours are `#rrggbb`; normalise a `#abc` first.
//
// The sRGB decode threshold is 0.03928 (WCAG 2.x as written). sRGB's own
// 0.04045 gives the same result for every 8-bit channel: no integer value
// lies between 10.02 and 10.31, the two thresholds times 255.
function channel(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
export function relativeLuminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255)
       + 0.7152 * channel((n >> 8) & 255)
       + 0.0722 * channel(n & 255);
}
export function contrastRatio(a, b) {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
