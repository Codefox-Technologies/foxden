/**
 * A 95% interval of the difference between the winner's click share and the runner-up's. The words change; the pick
 * does not.
 */
export interface Group {
  clicked: number;
  of: number;
}

export const CLOSE_CALL_WORDS = {
  chance: "With groups this size, a lead this small could be chance.",
  real: "With groups this size, the lead is probably not chance.",
} as const;

export function closeCall(winner: Group, runnerUp: Group): { low: number; high: number; probablyReal: boolean; words: string } {
  if (winner.of <= 0 || runnerUp.of <= 0) return { low: 0, high: 0, probablyReal: false, words: CLOSE_CALL_WORDS.chance };
  const p1 = winner.clicked / winner.of;
  const p2 = runnerUp.clicked / runnerUp.of;
  const se = Math.sqrt((p1 * (1 - p1)) / winner.of + (p2 * (1 - p2)) / runnerUp.of);
  const diff = p1 - p2;
  const low = diff - 1.96 * se;
  const high = diff + 1.96 * se;
  const probablyReal = se > 0 ? low > 0 : diff > 0;
  return { low, high, probablyReal, words: probablyReal ? CLOSE_CALL_WORDS.real : CLOSE_CALL_WORDS.chance };
}
