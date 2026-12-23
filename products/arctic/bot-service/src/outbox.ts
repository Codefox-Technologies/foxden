/**
 * One bot's delivery queue to the app: in order, one at a time, retried until taken, so "done" never overtakes
 * the lines it closes.
 * In memory only: a journal would hold meeting text in plaintext on a mount other containers share.
 * At-least-once: a request the app finished after our timeout is sent again, so every event must be safe to
 * apply twice.
 */

/**
 * Doubles per failed attempt up to BACKOFF_CAP_MS. Not `@codefox/shared/jobs/retry.ts`: this image is built
 * from bot-service/ alone, and here the give-up deadline cuts the delay short.
 */
const BACKOFF_START_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
/** So bots that lost the app together do not come back in step. */
const JITTER = 0.2;
/**
 * The app is up and refusing this event, and retrying it for ever would stall every event behind it. Transport
 * errors, timeouts, 408 and 429 do not count: they retry until the give-up.
 */
export const MAX_SERVER_ERRORS = 8;
/** A bound on memory while the app is away: about a 4 h meeting's lines. */
export const MAX_QUEUE = 5_000;
/** After close(): how long what is left may keep retrying. */
export const GIVE_UP_MS = 15 * 60_000;

/** Counts only: never a body, which would put meeting text in the logs. */
export interface OutboxStats {
  delivered: number;
  retried: number;
  /** On a 4xx other than 408/429. */
  rejected: number;
  /** After MAX_SERVER_ERRORS 5xx answers. */
  exhausted: number;
  /** At push, because the queue was full. */
  overflowed: number;
  /** By the give-up after close(). */
  abandoned: number;
  /** Includes the one in flight. */
  pending: number;
}

export interface Outbox {
  /** Never blocks and never throws. `keep` exempts it from MAX_QUEUE: losing "done" loses the notes. */
  push(body: string, keep?: boolean): void;
  /** False after `ms`. */
  drain(ms: number): Promise<boolean>;
  /** Nothing more is coming: starts the GIVE_UP_MS clock. Idempotent. */
  close(): void;
  stats(): OutboxStats;
}

export interface OutboxDeps {
  /** Rejects on a transport error or timeout. */
  send: (body: string) => Promise<number>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createOutbox({
  send,
  now = Date.now,
  sleep = realSleep,
  random = Math.random,
}: OutboxDeps): Outbox {
  const queue: { body: string; attempts: number; serverErrors: number }[] = [];
  const counts = { delivered: 0, retried: 0, rejected: 0, exhausted: 0, overflowed: 0, abandoned: 0 };
  let running = false;
  let closedAt: number | null = null;
  let idle: (() => void)[] = [];

  const giveUpLeft = (): number =>
    closedAt === null ? Infinity : closedAt + GIVE_UP_MS - now();

  async function run(): Promise<void> {
    running = true;
    // For the backoff. Reset by a 2xx or a 4xx, not by dropping an exhausted event: the next one will most likely
    // meet the same failing app.
    let failures = 0;
    while (queue.length > 0) {
      const head = queue[0];
      if (head.attempts++ > 0) counts.retried++;
      const code = await send(head.body).catch(() => 0);
      if (code >= 200 && code < 300) {
        queue.shift();
        counts.delivered++;
        failures = 0;
        continue;
      }
      if (code >= 400 && code < 500 && code !== 408 && code !== 429) {
        queue.shift();
        counts.rejected++;
        failures = 0;
        continue;
      }
      if (code >= 500 && ++head.serverErrors >= MAX_SERVER_ERRORS) {
        queue.shift();
        counts.exhausted++;
        continue;
      }
      failures++;
      // Checked after a failure, never before a first attempt, so an event pushed late still gets one try.
      if (giveUpLeft() <= 0) {
        counts.abandoned += queue.length;
        queue.length = 0;
        break;
      }
      const backoff = Math.min(BACKOFF_CAP_MS, BACKOFF_START_MS * 2 ** (failures - 1));
      const jittered = backoff * (1 - JITTER + 2 * JITTER * random());
      await sleep(Math.min(jittered, giveUpLeft()));
    }
    running = false;
    for (const resolve of idle.splice(0)) resolve();
  }

  return {
    push(body, keep = false) {
      if (queue.length >= MAX_QUEUE && !keep) {
        counts.overflowed++;
        return;
      }
      queue.push({ body, attempts: 0, serverErrors: 0 });
      if (!running) void run();
    },
    drain(ms) {
      if (!running) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          idle = idle.filter((f) => f !== done);
          resolve(false);
        }, ms);
        idle.push(done);
      });
    },
    close() {
      closedAt ??= now();
    },
    stats: () => ({ ...counts, pending: queue.length }),
  };
}
