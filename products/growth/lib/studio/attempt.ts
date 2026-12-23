/**
 * One ask's id on a screen: a press after a timeout sends the same id, so the first ask's draft is found instead of a
 * second made and billed. A state that does not name the current attempt was never answered by the server for it (a
 * dropped connection, a deploy mid-press): its outcome is unknown, so the id is kept.
 */
export interface AttemptAnswer {
  attempt?: string;
  /** The outcome is not known: the same ask may be sent again as it is. */
  keepAttempt?: boolean;
}

export function endsAttempt(state: AttemptAnswer, current: string): boolean {
  return state.attempt === current && !state.keepAttempt;
}
