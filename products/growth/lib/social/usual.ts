/** The average, or null with fewer than `least` of them. */
export function usualOf(values: readonly number[], least: number): number | null {
  return values.length >= least ? values.reduce((a, b) => a + b, 0) / values.length : null;
}
