/** WCAG 2.x relative luminance of a `#rrggbb` colour, 0 (black) to 1 (white). */
export function relativeLuminance(hex: string): number;
/** WCAG 2.x contrast ratio between two `#rrggbb` colours: symmetric, 1 to 21. */
export function contrastRatio(a: string, b: string): number;
