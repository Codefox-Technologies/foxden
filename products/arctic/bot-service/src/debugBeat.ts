import { withTimeoutResult } from "./worker/async.js";
import { isActive } from "./types.js";
import type { BotHandle } from "./types.js";

/**
 * POST /debug/camera-beat replays the tile's motion through the same page trigger the timer uses, so what you
 * check is what ships. Its own module because server.ts listens on import.
 */

/**
 * The endpoint has no sign-in, which is safe only because every compose file publishes the port on loopback.
 * This cooldown is the part that holds without that: each call costs CDP work on the session the recorder,
 * chat and roster share.
 */
export const BEAT_FANOUT_COOLDOWN_MS = 5_000;

/**
 * A wedged page can hang a page.evaluate, and the request must not hang with it. The production callback has a
 * tighter limit of its own; this one covers any other that is passed in.
 */
export const BEAT_FIRE_TIMEOUT_MS = 5_000;

interface BeatFanoutResult {
  fired: number;
  /** Reached, but could not start the beat. */
  declined?: number;
  /** True only when the throttle turned this call away, so `fired: 0` is not read as "nothing was running". */
  cooledDown?: true;
}

export interface BeatFanoutOptions {
  now?: () => number;
  /** The sting, which the timer plays; "join" would play the opening. */
  kind?: "join" | "sting";
}

export type CameraBeatFanout = (handles: Iterable<BotHandle>) => Promise<BeatFanoutResult>;

/**
 * The cooldown lives in this closure, so the server's single instance is the process-wide gate. One dead page
 * never fails the request or stops the other meetings' beats.
 */
export function createCameraBeatFanout(opts: BeatFanoutOptions = {}): CameraBeatFanout {
  const now = opts.now ?? Date.now;
  const kind = opts.kind ?? "sting";
  let lastAttemptedAt = Number.NEGATIVE_INFINITY;
  let inFlight = false;

  return async (handles: Iterable<BotHandle>): Promise<BeatFanoutResult> => {
    const at = now();
    if (inFlight || at - lastAttemptedAt < BEAT_FANOUT_COOLDOWN_MS) {
      return { fired: 0, cooledDown: true };
    }

    const fires = [];
    for (const handle of handles) {
      const fire = handle.fireCameraBeat;
      if (!fire || !isActive(handle)) continue;
      fires.push(fire);
    }
    if (fires.length === 0) return { fired: 0 };

    // Claim the throttle first: a declined or wedged page still cost the work it protects.
    lastAttemptedAt = at;
    inFlight = true;
    try {
      const pushes = fires.map((fire) => {
        try {
          return withTimeoutResult(Promise.resolve(fire(kind)), BEAT_FIRE_TIMEOUT_MS, false);
        } catch {
          return Promise.resolve(false);
        }
      });
      const results = await Promise.all(pushes);
      const fired = results.filter(Boolean).length;
      const declined = results.length - fired;
      return declined > 0 ? { fired, declined } : { fired };
    } finally {
      inFlight = false;
    }
  };
}
