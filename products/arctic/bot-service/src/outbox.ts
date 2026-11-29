/**
 * One bot's delivery queue to the app. Every callback a worker emits
 * (callbacks.ts) is pushed here and sent in the order it was emitted, one
 * request at a time, until the app takes it.
 *
 * Before this, each callback was one POST: a transcript line that met an app
 * mid-restart (every deploy) or a passing 5xx was gone, and so was the "done"
 * that starts the notes. In order and one at a time matters as much as the
 * retry: "done" can never overtake the lines it closes, so the notes the app
 * starts on it are written from the whole transcript.
 *
 * Memory only, on purpose. A journal on disk would hold meeting text in
 * plaintext on a mount other containers share, and a bot process that dies
 * has lost the meeting anyway.
 *
 * At-least-once: a request the app finished after our timeout fired is sent
 * again, so every event the app receives must be safe to apply twice (stable
 * ids, see types.ts).
 */

/**
 * First retry delay; doubles per failed attempt up to BACKOFF_CAP_MS.
 *
 * The suite's shared retry policy (`@codefox/shared/jobs/retry.ts`) states
 * nearly this formula, but this container does not consume `@codefox/shared`
 * (its image is built from bot-service/ alone), and here the jittered delay is
 * not clamped back to the cap and is cut short by the give-up deadline. So the
 * three lines stay.
 */
const BACKOFF_START_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
/** ±20%, so bots that lost the app together do not come back in step. */
const JITTER = 0.2;
/**
 * 5xx answers one event may collect before it is dropped. The app is up and
 * refusing this event; retrying it forever would stall every event behind it.
 * Transport errors, timeouts, 408 and 429 do not count: those are an app that
 * is restarting or busy, and they retry until the give-up.
 */
export const MAX_SERVER_ERRORS = 8;
/** Bound on memory while the app is away: roughly a 4 h meeting's worth of lines. */
export const MAX_QUEUE = 5_000;
/** After close(): how long what is left may keep retrying before it is dropped. */
export const GIVE_UP_MS = 15 * 60_000;

/** Counts only: never a body, which would put meeting text in the logs. */
export interface OutboxStats {
  delivered: number;
  /** Sends after an event's first attempt. Above 0 only while the app was away. */
  retried: number;
  /** Dropped on a 4xx other than 408/429 (bad signature, bad body). */
  rejected: number;
  /** Dropped after MAX_SERVER_ERRORS 5xx answers. */
  exhausted: number;
  /** Dropped at push because the queue was full. */
  overflowed: number;
  /** Dropped by the give-up after close(). */
  abandoned: number;
  /** Still queued, including the one in flight. */
  pending: number;
}

export interface Outbox {
  /**
   * Queue one body. Never blocks and never throws. `keep` exempts it from
   * MAX_QUEUE: a status event is a handful per meeting, and losing "done"
   * loses the notes.
   */
  push(body: string, keep?: boolean): void;
  /** Resolve true once nothing is queued or in flight, or false after `ms`. */
  drain(ms: number): Promise<boolean>;
  /** Nothing more is coming: start the GIVE_UP_MS clock. Idempotent. */
  close(): void;
  stats(): OutboxStats;
}

export interface OutboxDeps {
  /** Send one body. Resolve with the HTTP status; reject on a transport error or timeout. */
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
    // Failed attempts in a row, for the backoff. Reset by a 2xx or a 4xx (a
    // healthy app answering); not by dropping an exhausted event, since the
    // next one will most likely meet the same failing app.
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
      // Checked after a failure, never before a first attempt: an event
      // pushed late still gets one try, and the last sleep below ends on the
      // deadline so the head gets one there too.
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
