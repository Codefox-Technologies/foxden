/**
 * Shown while a person has no board to open, so it tells nobody that boards they can't read exist, and
 * until they skip it.
 */
export const WELCOME_COOKIE = "sechura_welcome";

export const showsWelcome = (input: { boards: number; dismissedBy: string | undefined; principalId: string }) =>
  input.boards === 0 && input.dismissedBy !== input.principalId;
