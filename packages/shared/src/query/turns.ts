import { QueryError } from "./parse.ts";

/** Statements running at once in this process: the connections of a product's query pool. */
const AT_ONCE = 3;
/** Waiting for one of them, everybody's together and one person's. */
const WAITING = 20;
const WAITING_EACH = 2;
const WAIT_MS = 3_000;

/**
 * One query a person, so nobody holds every connection. One that waits too long leaves the queue, so a query
 * nobody waits for any more never reaches the database.
 */
export function createTurns(waitMs = WAIT_MS) {
  const running = new Set<string>();
  const queue: Array<{ who: string; start: () => void }> = [];
  const next = () => {
    for (const waiting of [...queue]) {
      if (running.size >= AT_ONCE) return;
      if (running.has(waiting.who)) continue;
      queue.splice(queue.indexOf(waiting), 1);
      running.add(waiting.who);
      waiting.start();
    }
  };
  return async <T>(who: string, run: () => Promise<T>): Promise<T> => {
    const busy = () => new QueryError(running.has(who) ? "Another query of yours is still running. Run one at a time; try this one again when it is done." : "Too many queries are running. Try again in a moment.", "slow");
    if (queue.length >= WAITING || queue.filter((q) => q.who === who).length >= WAITING_EACH) throw busy();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        queue.splice(queue.indexOf(mine), 1);
        reject(busy());
      }, waitMs);
      const mine = { who, start: () => (clearTimeout(timer), resolve()) };
      queue.push(mine);
      next();
    });
    try {
      return await run();
    } finally {
      running.delete(who);
      next();
    }
  };
}
