/** Integer micro-USD → a dollar string, never a float computation the console
 *  itself has to keep correct: the division here is display-only. */
export function formatMicroUsd(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
