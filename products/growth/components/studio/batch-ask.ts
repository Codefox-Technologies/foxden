import type { ItemAttempts } from "./item-attempts";

/**
 * Foxden Admin is sighted first on every ask while material is picked, Try again and Draft again too.
 * The item's request id is kept only while the answer is unknown (the action said so, or it threw).
 */
export async function askItem<A extends { keepAttempt?: boolean }>(attempts: ItemAttempts, key: string, ask: (attempt: string) => Promise<A>, how: { again?: boolean; sight?: (() => Promise<unknown>) | null } = {}): Promise<A | { thrown: true }> {
  // Draft again is a new ask of its own.
  if (how.again) attempts.renew(key);
  if (how.sight) await how.sight();
  try {
    const answer = await ask(attempts.for(key));
    attempts.answered(key, answer.keepAttempt === true);
    return answer;
  } catch {
    // Thrown: the outcome is unknown, so the item keeps its id and the next ask finds what this one made.
    return { thrown: true };
  }
}

/** Each item with no draft yet: one ready or used is left as it is. */
export function toDraft<T>(items: readonly T[], stateOf: (item: T) => string | undefined): T[] {
  return items.filter((item) => {
    const state = stateOf(item);
    return state !== "ready" && state !== "used";
  });
}
