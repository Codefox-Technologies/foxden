/**
 * Keep the platform's live captions on for the whole call.
 *
 * The bot turns captions on once at join and once more when speaker attribution
 * is stuck at 25 s. A call where both miss (Meet slow to mount the strip, the
 * button moved, a toggle pressed twice) ran to the end on speech to text alone.
 * This wraps the caption lane's reader: while no caption region is on the page
 * for `missMs`, it asks the join module to turn captions on again, at most once
 * per `retryMs`, for as long as the call lasts. A read that failed (null) says
 * nothing either way and is ignored.
 */

import type { CaptionRead } from "./join/meetCaptions.js";

export const CAPTION_KEEP_MISS_MS = 20_000;
export const CAPTION_KEEP_RETRY_MS = 30_000;

export interface CaptionKeeperOptions {
  enable: () => Promise<void>;
  log?: (msg: string) => void;
  now?: () => number;
  missMs?: number;
  retryMs?: number;
}

export function keepCaptionsOn(
  read: () => Promise<CaptionRead | null>,
  opts: CaptionKeeperOptions,
): () => Promise<CaptionRead | null> {
  const now = opts.now ?? Date.now;
  const missMs = opts.missMs ?? CAPTION_KEEP_MISS_MS;
  const retryMs = opts.retryMs ?? CAPTION_KEEP_RETRY_MS;
  let missSince: number | null = null;
  let lastAttempt = -Infinity;
  let attempts = 0;
  let inFlight = false;

  return async () => {
    const r = await read();
    if (!r) return r;
    const t = now();
    if (r.regionFound) {
      if (missSince !== null && attempts > 0) {
        opts.log?.(`captions on again after ${attempts} retry attempt(s)`);
      }
      missSince = null;
      attempts = 0;
      return r;
    }
    missSince ??= t;
    if (!inFlight && t - missSince >= missMs && t - lastAttempt >= retryMs) {
      inFlight = true;
      attempts += 1;
      lastAttempt = t;
      opts.log?.(`captions off for ${Math.round((t - missSince) / 1000)}s; turning them on (attempt ${attempts})`);
      void opts
        .enable()
        .catch(() => {})
        .finally(() => {
          inFlight = false;
          lastAttempt = now();
        });
    }
    return r;
  };
}
