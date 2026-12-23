/** For display only: integer micro-USD is what is stored and compared. */
export function formatMicroUsd(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
