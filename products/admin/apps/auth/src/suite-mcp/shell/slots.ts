/** `packages/suite/programs.json` holds memory for as many. */
export const SHELLS_AT_ONCE = 3;
/** So nobody holds every place. */
export const SHELLS_PER_PERSON = 2;

/** So people at work always have one. */
export const STORED_SHELLS_AT_ONCE = 2;

const running = new Map<string, number>();
let total = 0;
let stored = 0;
const waiting: Array<{ who: string; scheduled: boolean; start: () => void }> = [];

const free = (who: string, scheduled: boolean) => total < SHELLS_AT_ONCE && (!scheduled || stored < STORED_SHELLS_AT_ONCE) && (running.get(who) ?? 0) < SHELLS_PER_PERSON;

function take(who: string, scheduled: boolean): () => void {
  total++;
  if (scheduled) stored++;
  running.set(who, (running.get(who) ?? 0) + 1);
  return () => {
    total--;
    if (scheduled) stored--;
    const left = running.get(who)! - 1;
    if (left) running.set(who, left);
    else running.delete(who);
    const next = waiting.findIndex((w) => free(w.who, w.scheduled));
    if (next >= 0) waiting.splice(next, 1)[0]!.start();
  };
}

/** Given back by calling what this answers; null when none came free within `waitMs`. */
export function shellSlot(who: string, waitMs: number, scheduled = false): Promise<(() => void) | null> {
  if (free(who, scheduled)) return Promise.resolve(take(who, scheduled));
  return new Promise((resolve) => {
    const entry = {
      who,
      scheduled,
      start: () => {
        clearTimeout(timer);
        resolve(take(who, scheduled));
      },
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(entry), 1);
      resolve(null);
    }, waitMs);
    waiting.push(entry);
  });
}
