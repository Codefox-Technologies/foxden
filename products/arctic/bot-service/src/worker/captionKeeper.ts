/**
 * Captions can fail to turn on at the join (a slow strip, a moved button, a toggle pressed twice), so while no
 * caption region shows for `missMs`, ask again, at most once per `retryMs`. A failed read (null) says nothing
 * and is ignored.
 */

import type { CaptionRead } from "./join/meetCaptions.js";

const CAPTION_KEEP_MISS_MS = 20_000;
const CAPTION_KEEP_RETRY_MS = 30_000;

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
